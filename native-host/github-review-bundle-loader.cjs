'use strict';

const API_ROOT = 'https://api.github.com';
const API_VERSION = '2022-11-28';
const REPOSITORY = Object.freeze({ owner: 'manish91082-coder', name: 'dual-ai-autonomous-engine' });
const REPOSITORY_FULL_NAME = REPOSITORY.owner + '/' + REPOSITORY.name;
const OWNER = REPOSITORY.owner;
const BOT = 'github-actions[bot]';
const BASE_BRANCH = 'main';
const MAX_DIFF_BYTES = 100 * 1024;
const MAX_JSON_BYTES = 512 * 1024;
const MAX_SUMMARY_BYTES = 8 * 1024;
const DEFAULT_TIMEOUT_MS = 12_000;
const SAFE_STATES = new Set(['READY_FOR_HUMAN_REVIEW', 'COMPLETE_DRAFT_PR_OPEN']);
const SECRET_PATTERNS = [
  /nvapi-[A-Za-z0-9_-]{20,}/,
  /github_pat_[A-Za-z0-9_]{20,}/,
  /ghp_[A-Za-z0-9]{20,}/,
  /sk-(?:proj-)?[A-Za-z0-9_-]{24,}/,
  /Bearer\s+[A-Za-z0-9._~+/-]{20,}/i,
];
const FENCE = String.fromCharCode(96).repeat(3);

class ReviewBundleLoadError extends Error {
  constructor(code) { super(code); this.name = 'ReviewBundleLoadError'; this.code = code; }
}
function fail(code) { throw new ReviewBundleLoadError(code); }
function bytes(value) { return Buffer.byteLength(String(value ?? ''), 'utf8'); }
function normalized(value) { return String(value ?? '').replace(/\s+/g, ' ').trim(); }

function parseContract(body) {
  if (typeof body !== 'string' || bytes(body) > 64 * 1024) fail('MISSION_CONTRACT_INVALID');
  const begin = '<!-- AUTO-AGENT:BEGIN -->';
  const end = '<!-- AUTO-AGENT:END -->';
  const start = body.indexOf(begin);
  const finish = body.indexOf(end, start + begin.length);
  if (start < 0 || finish <= start || body.indexOf(begin, start + begin.length) !== -1 ||
      body.indexOf(end, finish + end.length) !== -1) fail('MISSION_CONTRACT_INVALID');
  let raw = body.slice(start + begin.length, finish).trim();
  if (raw.startsWith(FENCE)) {
    const newline = raw.indexOf('\n');
    if (newline < 0) fail('MISSION_CONTRACT_INVALID');
    raw = raw.slice(newline + 1).trim();
    if (!raw.endsWith(FENCE)) fail('MISSION_CONTRACT_INVALID');
    raw = raw.slice(0, -FENCE.length).trim();
  }
  let contract;
  try { contract = JSON.parse(raw); } catch { fail('MISSION_CONTRACT_INVALID'); }
  if (!contract || typeof contract !== 'object' || Array.isArray(contract) ||
      typeof contract.goal !== 'string' || !contract.goal.trim() || bytes(contract.goal) > 12 * 1024 ||
      typeof contract.project_id !== 'string' || !/^[A-Z0-9][A-Z0-9_-]{1,63}$/.test(contract.project_id) ||
      !Number.isInteger(contract.max_iterations) || contract.max_iterations < 1 || contract.max_iterations > 8 ||
      !Array.isArray(contract.acceptance_criteria) || contract.acceptance_criteria.length < 1 ||
      contract.acceptance_criteria.length > 40 ||
      !contract.acceptance_criteria.every(item => typeof item === 'string' && item.trim() && bytes(item) <= 2000)) {
    fail('MISSION_CONTRACT_INVALID');
  }
  return contract;
}

function decodeContentFile(payload) {
  if (!payload || payload.encoding !== 'base64' || typeof payload.content !== 'string' ||
      !Number.isSafeInteger(payload.size) || payload.size < 1 || payload.size > MAX_JSON_BYTES) {
    fail('MISSION_STATE_UNAVAILABLE');
  }
  const encoded = payload.content.replace(/\s+/g, '');
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) {
    fail('MISSION_STATE_INVALID');
  }
  const raw = Buffer.from(encoded, 'base64');
  if (raw.length !== payload.size || raw.length > MAX_JSON_BYTES) fail('MISSION_STATE_INVALID');
  let state;
  try { state = JSON.parse(raw.toString('utf8')); } catch { fail('MISSION_STATE_INVALID'); }
  if (!state || typeof state !== 'object' || Array.isArray(state)) fail('MISSION_STATE_INVALID');
  return state;
}

function validateMissionState(state, issueNumber, contract, pullRequest, runId) {
  if (state.schema_version !== 1 || state.issue_number !== issueNumber ||
      !/^[a-f0-9]{64}$/.test(state.goal_hash || '') ||
      normalized(state.goal) !== normalized(contract.goal) ||
      state.project_id !== contract.project_id ||
      !Array.isArray(state.acceptance_criteria) ||
      state.acceptance_criteria.length !== contract.acceptance_criteria.length ||
      !state.acceptance_criteria.every((item, index) => normalized(item) === normalized(contract.acceptance_criteria[index])) ||
      !Array.isArray(state.allowed_paths) || state.allowed_paths.length < 1 || state.allowed_paths.length > 100 ||
      !state.allowed_paths.every(path => typeof path === 'string' && path.length > 0 && path.length <= 240 &&
        !path.startsWith('/') && !path.includes('\\') && !path.split('/').some(part => part === '..' || part === '.')) ||
      !Number.isInteger(state.iteration) || state.iteration < 1 || state.iteration > contract.max_iterations ||
      !Number.isInteger(state.model_calls) || state.model_calls < 1 || state.model_calls > 18 ||
      !SAFE_STATES.has(state.status) || state.last_test_status !== 'PASS' ||
      typeof state.last_test_report !== 'string' || bytes(state.last_test_report) < 1 ||
      bytes(state.last_test_report) > MAX_SUMMARY_BYTES) fail('MISSION_STATE_NOT_ACCEPTED');

  const review = state.last_review;
  if (!review || review.decision !== 'complete' || typeof review.summary !== 'string' ||
      bytes(review.summary) > 4000 || !Array.isArray(review.acceptance_criteria) ||
      review.acceptance_criteria.length !== contract.acceptance_criteria.length ||
      !review.acceptance_criteria.every((item, index) =>
        item && normalized(item.criterion) === normalized(contract.acceptance_criteria[index]) &&
        item.status === 'verified' && typeof item.evidence === 'string' && item.evidence.trim()) ||
      !Array.isArray(review.critical_findings) || review.critical_findings.length !== 0 ||
      !Array.isArray(review.required_changes) || review.required_changes.length !== 0 ||
      !Array.isArray(review.evidence_gaps) || review.evidence_gaps.length !== 0) {
    fail('ULTRA_REVIEW_NOT_ACCEPTED');
  }

  const handoff = state.post_review_handoff;
  if (!handoff || handoff.result !== 'DRAFT_PR_CREATED_AUTOMATICALLY' ||
      String(handoff.workflow_run) !== String(runId) ||
      handoff.pull_request_number !== pullRequest.number ||
      handoff.pull_request_url !== pullRequest.html_url ||
      handoff.created_by !== BOT ||
      handoff.repository_actions_permission !== 'verified_working' ||
      handoff.pull_request_state !== 'open' || handoff.draft !== true ||
      handoff.merged !== false || handoff.production_deployment !== 'not_performed') {
    fail('DRAFT_HANDOFF_NOT_VERIFIED');
  }
  return { review, verification: state.last_test_report };
}

function validateJobEvidence(run, jobs) {
  if (!run || run.name !== 'AUTO-AGENT Nemotron autonomous loop' ||
      !['issues', 'issue_comment', 'workflow_dispatch'].includes(run.event) || run.status !== 'completed' || run.conclusion !== 'success' ||
      typeof run.html_url !== 'string' || !Number.isSafeInteger(run.id) || run.id < 1) {
    fail('MISSION_WORKFLOW_NOT_SUCCESSFUL');
  }
  if (!Array.isArray(jobs)) fail('MISSION_JOBS_INVALID');
  const byName = new Map(jobs.map(job => [job.name, job]));
  for (const name of ['build', 'verify', 'review']) {
    const job = byName.get(name);
    if (!job || job.status !== 'completed' || job.conclusion !== 'success') {
      fail(name === 'verify' ? 'SECRET_FREE_VERIFICATION_NOT_SUCCESSFUL' :
        name === 'review' ? 'NEMOTRON_ULTRA_REVIEW_NOT_SUCCESSFUL' : 'NEMOTRON_BUILD_NOT_SUCCESSFUL');
    }
  }
  const verifyStep = byName.get('verify').steps?.find(step => step.name === 'Verify patch in fresh secret-free runner');
  const reviewStep = byName.get('review').steps?.find(step => step.name === 'Independent Nemotron audit and autonomous continuation');
  const buildStep = byName.get('build').steps?.find(step => step.name === 'Run one bounded Nemotron implementation iteration');
  if (!buildStep || buildStep.conclusion !== 'success' ||
      !verifyStep || verifyStep.conclusion !== 'success' ||
      !reviewStep || reviewStep.conclusion !== 'success') fail('MISSION_EVIDENCE_STEPS_NOT_SUCCESSFUL');
  return run.html_url;
}

function safeWorkflowSummary(review) {
  const payload = {
    summary: review.summary,
    acceptance_criteria: review.acceptance_criteria.map(item => ({
      status: item.status,
      evidence: String(item.evidence).slice(0, 180),
    })),
    critical_findings: review.critical_findings,
    required_changes: review.required_changes,
    evidence_gaps: review.evidence_gaps,
  };
  const result = JSON.stringify(payload);
  if (bytes(result) > MAX_SUMMARY_BYTES) fail('ULTRA_REVIEW_SUMMARY_TOO_LARGE');
  return result;
}

function validateRunRecord(run, expectedId) {
  if (!run || run.id !== Number(expectedId) || run.name !== 'AUTO-AGENT Nemotron autonomous loop' ||
      !['issues', 'issue_comment', 'workflow_dispatch'].includes(run.event) || run.status !== 'completed' || run.conclusion !== 'success' ||
      typeof run.html_url !== 'string' ||
      run.html_url !== 'https://github.com/' + REPOSITORY_FULL_NAME + '/actions/runs/' + Number(expectedId)) {
    fail('MISSION_WORKFLOW_NOT_SUCCESSFUL');
  }
  return run.html_url;
}

function createGitHubReviewBundleLoader({
  fetchImpl = globalThis.fetch,
  requestTimeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  if (typeof fetchImpl !== 'function') fail('FETCH_UNAVAILABLE');
  if (!Number.isFinite(requestTimeoutMs) || requestTimeoutMs < 100 || requestTimeoutMs > 30_000) {
    fail('REQUEST_TIMEOUT_INVALID');
  }

  async function request(path, accept = 'application/vnd.github+json', maxBytes = MAX_JSON_BYTES) {
    if (typeof path !== 'string' || !path.startsWith('/repos/' + REPOSITORY_FULL_NAME + '/') ||
        path.includes('..') || path.includes('\\')) fail('GITHUB_PATH_NOT_ALLOWED');
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), requestTimeoutMs);
    try {
      const response = await fetchImpl(API_ROOT + path, {
        method: 'GET',
        headers: {
          Accept: accept,
          'X-GitHub-Api-Version': API_VERSION,
          'User-Agent': 'Dual-AI-Studio-ReadOnly-Review-Bundle/1.0',
        },
        signal: controller.signal,
        redirect: 'error',
      });
      if (!response || response.ok !== true) {
        fail(response?.status === 404 ? 'GITHUB_EVIDENCE_NOT_FOUND' : 'GITHUB_EVIDENCE_REQUEST_FAILED');
      }
      const text = await response.text();
      if (bytes(text) > maxBytes) fail('GITHUB_EVIDENCE_TOO_LARGE');
      if (accept === 'application/vnd.github+json') {
        let parsed;
        try { parsed = JSON.parse(text); } catch { fail('GITHUB_EVIDENCE_JSON_INVALID'); }
        return parsed;
      }
      return text;
    } catch (error) {
      if (error instanceof ReviewBundleLoadError) throw error;
      if (error?.name === 'AbortError') fail('GITHUB_EVIDENCE_TIMEOUT');
      fail('GITHUB_EVIDENCE_NETWORK_ERROR');
    } finally {
      clearTimeout(timeout);
    }
  }

  async function loadReviewBundle(payload) {
    if (!payload || !Number.isSafeInteger(payload.issueNumber) || payload.issueNumber < 1 ||
        !Number.isSafeInteger(payload.pullRequestNumber) || payload.pullRequestNumber < 1 ||
        typeof payload.headSha !== 'string' || !/^[a-f0-9]{40}$/i.test(payload.headSha) ||
        !Number.isInteger(payload.reviewCycle) || payload.reviewCycle < 1 || payload.reviewCycle > 2) {
      fail('REVIEW_SCOPE_INVALID');
    }

    const issue = await request('/repos/' + REPOSITORY_FULL_NAME + '/issues/' + payload.issueNumber);
    if (issue.number !== payload.issueNumber || issue.state !== 'open' ||
        !String(issue.title || '').startsWith('[AUTO-ENG]') || issue.user?.login !== OWNER ||
        issue.html_url !== 'https://github.com/' + REPOSITORY_FULL_NAME + '/issues/' + payload.issueNumber) {
      fail('MISSION_ISSUE_NOT_ALLOWED');
    }
    const contract = parseContract(issue.body);

    const pr = await request('/repos/' + REPOSITORY_FULL_NAME + '/pulls/' + payload.pullRequestNumber);
    if (pr.number !== payload.pullRequestNumber || pr.state !== 'open' || pr.draft !== true ||
        pr.merged !== false || pr.base?.ref !== BASE_BRANCH ||
        pr.base?.repo?.full_name !== REPOSITORY_FULL_NAME ||
        pr.head?.repo?.full_name !== REPOSITORY_FULL_NAME ||
        pr.head?.ref !== 'auto-agent/goal-' + payload.issueNumber ||
        pr.head?.sha !== payload.headSha || pr.user?.login !== BOT ||
        pr.html_url !== 'https://github.com/' + REPOSITORY_FULL_NAME + '/pull/' + payload.pullRequestNumber) {
      fail('PULL_REQUEST_SCOPE_NOT_ALLOWED');
    }

    const changed = await request('/repos/' + REPOSITORY_FULL_NAME + '/pulls/' + payload.pullRequestNumber + '/files?per_page=100');
    if (!Array.isArray(changed) || changed.length < 1 || changed.length > 100 ||
        !changed.every(item => item && typeof item.filename === 'string')) fail('CHANGED_FILES_INVALID');
    const changedFiles = changed.map(item => item.filename);

    const stateRef = 'auto-agent/goal-' + payload.issueNumber;
    const statePath = '/repos/' + REPOSITORY_FULL_NAME + '/contents/.auto-agent/runs/' +
      payload.issueNumber + '/state.json?ref=' + encodeURIComponent(stateRef);
    const state = decodeContentFile(await request(statePath));
    const handoff = state.post_review_handoff;
    if (!handoff || !Number.isSafeInteger(Number(handoff.workflow_run)) || Number(handoff.workflow_run) < 1 ||
        handoff.pull_request_number !== pr.number || handoff.pull_request_url !== pr.html_url) {
      fail('DRAFT_HANDOFF_NOT_VERIFIED');
    }
    const runId = Number(handoff.workflow_run);
    const run = await request('/repos/' + REPOSITORY_FULL_NAME + '/actions/runs/' + runId);
    const runUrl = validateRunRecord(run, runId);
    const jobsPayload = await request('/repos/' + REPOSITORY_FULL_NAME + '/actions/runs/' + runId + '/jobs?per_page=100');
    validateJobEvidence(run, jobsPayload.jobs);

    // Validate the persisted mission contract before comparing the PR file set
    // against allowed_paths, so malformed state gets its precise fail-closed code.
    const validated = validateMissionState(state, payload.issueNumber, contract, pr, runId);
    const expectedFiles = new Set(state.allowed_paths);
    expectedFiles.add('.auto-agent/runs/' + payload.issueNumber + '/state.json');
    if (expectedFiles.size !== changedFiles.length || changedFiles.some(path => !expectedFiles.has(path))) {
      fail('MISSION_PATH_ALLOWLIST_MISMATCH');
    }
    const diff = await request('/repos/' + REPOSITORY_FULL_NAME + '/pulls/' +
      payload.pullRequestNumber, 'application/vnd.github.v3.diff', MAX_DIFF_BYTES);
    if (bytes(diff) < 1 || bytes(diff) > MAX_DIFF_BYTES) fail('PULL_REQUEST_DIFF_INVALID');

    const bundle = {
      schemaVersion: 1,
      repository: REPOSITORY,
      issue: {
        number: issue.number,
        title: issue.title,
        contract: JSON.stringify(contract),
        url: issue.html_url,
      },
      pullRequest: {
        number: pr.number,
        title: pr.title,
        headSha: pr.head.sha,
        baseSha: pr.base.sha,
        diff,
        url: pr.html_url,
      },
      changedFiles,
      verification: { status: 'SUCCESS', summary: validated.verification, url: runUrl },
      ultraReview: { status: 'SUCCESS', summary: safeWorkflowSummary(validated.review), url: runUrl },
    };
    if (SECRET_PATTERNS.some(pattern => pattern.test(JSON.stringify(bundle)))) fail('SECRET_LIKE_CONTENT_BLOCKED');
    return bundle;
  }

  return Object.freeze({ loadReviewBundle });
}

module.exports = {
  API_ROOT, API_VERSION, REPOSITORY, MAX_DIFF_BYTES,
  ReviewBundleLoadError, createGitHubReviewBundleLoader,
  parseContract, decodeContentFile, validateMissionState,
  validateJobEvidence, validateRunRecord, safeWorkflowSummary,
};
