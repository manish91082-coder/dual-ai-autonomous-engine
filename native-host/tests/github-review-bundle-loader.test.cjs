'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createGitHubReviewBundleLoader } = require('../github-review-bundle-loader.cjs');

const ISSUE_NUMBER = 7;
const PR_NUMBER = 17;
const SHA = '0123456789abcdef0123456789abcdef01234567';
const RUN = 7007;
const OWNER = 'manish91082-coder';
const REPO = 'dual-ai-autonomous-engine';
const BASE = 'https://api.github.com/repos/' + OWNER + '/' + REPO;
const RUN_URL = 'https://github.com/' + OWNER + '/' + REPO + '/actions/runs/' + RUN;
const CRITERIA = ['Deliver only one allowed file.', 'Pass secret-free verification.', 'Complete independent review.'];
const CONTRACT = {
  goal: 'Complete the small public-safe mission with evidence.',
  project_id: 'AUTO-ENG-07',
  max_iterations: 3,
  acceptance_criteria: CRITERIA,
};
const STATE = {
  schema_version: 1, issue_number: ISSUE_NUMBER, goal_hash: 'a'.repeat(64),
  goal: CONTRACT.goal, project_id: CONTRACT.project_id,
  iteration: 1, model_calls: 2, status: 'READY_FOR_HUMAN_REVIEW',
  allowed_paths: ['docs/mission.txt'], acceptance_criteria: CRITERIA,
  last_test_status: 'PASS',
  last_test_report: 'PASS: isolated secret-free verifier; one allowed path; secret scan clean.',
  last_review: {
    decision: 'complete',
    summary: 'Nemotron Ultra independently verified every acceptance criterion.',
    acceptance_criteria: CRITERIA.map(criterion => ({
      criterion, status: 'verified', evidence: 'Direct evidence from diff and verification report.',
    })),
    critical_findings: [], required_changes: [], evidence_gaps: [],
  },
  post_review_handoff: {
    result: 'DRAFT_PR_CREATED_AUTOMATICALLY', workflow_run: String(RUN),
    pull_request_number: PR_NUMBER,
    pull_request_url: 'https://github.com/' + OWNER + '/' + REPO + '/pull/' + PR_NUMBER,
    created_by: 'github-actions[bot]', repository_actions_permission: 'verified_working',
    pull_request_state: 'open', draft: true, merged: false, production_deployment: 'not_performed',
  },
};
const ISSUE_OBJECT = {
  number: ISSUE_NUMBER, title: '[AUTO-ENG] Safe bounded sample', state: 'open',
  user: { login: OWNER },
  html_url: 'https://github.com/' + OWNER + '/' + REPO + '/issues/' + ISSUE_NUMBER,
  body: 'Mission goal\n<!-- AUTO-AGENT:BEGIN -->\n' +
    String.fromCharCode(96).repeat(3) + 'json\n' + JSON.stringify(CONTRACT) + '\n' +
    String.fromCharCode(96).repeat(3) + '\n<!-- AUTO-AGENT:END -->',
};
const PULL = {
  number: PR_NUMBER, title: '[AUTO-ENG] Safe bounded sample', state: 'open', draft: true, merged: false,
  user: { login: 'github-actions[bot]' },
  base: { ref: 'main', sha: 'f'.repeat(40), repo: { full_name: OWNER + '/' + REPO } },
  head: { ref: 'auto-agent/goal-' + ISSUE_NUMBER, sha: SHA, repo: { full_name: OWNER + '/' + REPO } },
  html_url: 'https://github.com/' + OWNER + '/' + REPO + '/pull/' + PR_NUMBER,
};
const RUN_RECORD = {
  id: RUN, name: 'AUTO-AGENT Nemotron autonomous loop', event: 'issues',
  status: 'completed', conclusion: 'success', html_url: RUN_URL,
};
const JOBS = {
  jobs: [
    { name: 'build', status: 'completed', conclusion: 'success', steps: [
      { name: 'Run one bounded Nemotron implementation iteration', conclusion: 'success' },
    ] },
    { name: 'verify', status: 'completed', conclusion: 'success', steps: [
      { name: 'Verify patch in fresh secret-free runner', conclusion: 'success' },
    ] },
    { name: 'review', status: 'completed', conclusion: 'success', steps: [
      { name: 'Independent Nemotron audit and autonomous continuation', conclusion: 'success' },
    ] },
  ],
};
function jsonResponse(value, status = 200) {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(value) };
}
function textResponse(value, status = 200) {
  return { ok: status >= 200 && status < 300, status, text: async () => value };
}
function base64(value) { return Buffer.from(JSON.stringify(value), 'utf8').toString('base64'); }
const STATE_URL = BASE + '/contents/.auto-agent/runs/' + ISSUE_NUMBER +
  '/state.json?ref=auto-agent%2Fgoal-' + ISSUE_NUMBER;
const JOBS_URL = BASE + '/actions/runs/' + RUN + '/jobs?per_page=100';
function createFetcher(overrides = {}) {
  const calls = [];
  const routes = new Map([
    [BASE + '/issues/' + ISSUE_NUMBER, jsonResponse(ISSUE_OBJECT)],
    [BASE + '/pulls/' + PR_NUMBER, jsonResponse(PULL)],
    [BASE + '/pulls/' + PR_NUMBER + '/files?per_page=100', jsonResponse([
      { filename: '.auto-agent/runs/' + ISSUE_NUMBER + '/state.json' },
      { filename: 'docs/mission.txt' },
    ])],
    [STATE_URL, jsonResponse({
      encoding: 'base64',
      size: Buffer.byteLength(JSON.stringify(STATE)),
      content: base64(STATE),
    })],
    [BASE + '/actions/runs/' + RUN, jsonResponse(RUN_RECORD)],
    [JOBS_URL, jsonResponse(JOBS)],
  ]);
  const fetchImpl = async (url, options) => {
    calls.push({ url: String(url), options });
    if (Object.prototype.hasOwnProperty.call(overrides, String(url))) return overrides[String(url)];
    if (String(options.headers.Accept).includes('v3.diff')) {
      return textResponse('diff --git a/docs/mission.txt b/docs/mission.txt\n+public-safe mission\n');
    }
    return routes.get(String(url)) || jsonResponse({ message: 'not found' }, 404);
  };
  return { fetchImpl, calls };
}
function requestPayload(overrides = {}) {
  return { issueNumber: ISSUE_NUMBER, pullRequestNumber: PR_NUMBER, headSha: SHA, reviewCycle: 1, ...overrides };
}
function stateResponse(value) {
  return jsonResponse({
    encoding: 'base64',
    size: Buffer.byteLength(JSON.stringify(value)),
    content: base64(value),
  });
}

test('loads a same-issue/same-head bundle with successful build, fresh verification and Ultra evidence', async () => {
  const mock = createFetcher();
  const loader = createGitHubReviewBundleLoader({ fetchImpl: mock.fetchImpl });
  const bundle = await loader.loadReviewBundle(requestPayload());
  assert.equal(bundle.issue.number, ISSUE_NUMBER);
  assert.equal(JSON.parse(bundle.issue.contract).project_id, CONTRACT.project_id);
  assert.equal(bundle.pullRequest.headSha, SHA);
  assert.deepEqual(bundle.changedFiles, [
    '.auto-agent/runs/' + ISSUE_NUMBER + '/state.json', 'docs/mission.txt',
  ]);
  assert.equal(bundle.verification.status, 'SUCCESS');
  assert.match(bundle.verification.summary, /secret-free verifier/);
  assert.equal(bundle.ultraReview.status, 'SUCCESS');
  assert.match(bundle.ultraReview.summary, /independently verified/);
  assert.equal(bundle.verification.url, RUN_URL);
  assert.ok(mock.calls.every(call =>
    !Object.keys(call.options.headers).some(key => key.toLowerCase() === 'authorization')));
});

test('rejects a stale PR head before retrieving mission state', async () => {
  const mock = createFetcher({
    [BASE + '/pulls/' + PR_NUMBER]: jsonResponse({
      ...PULL, head: { ...PULL.head, sha: 'e'.repeat(40) },
    }),
  });
  const loader = createGitHubReviewBundleLoader({ fetchImpl: mock.fetchImpl });
  await assert.rejects(loader.loadReviewBundle(requestPayload()), e => e.code === 'PULL_REQUEST_SCOPE_NOT_ALLOWED');
  assert.equal(mock.calls.some(call => call.url.includes('/contents/')), false);
});

test('rejects a non-owner or non-AUTO-ENG mission issue', async () => {
  const mock = createFetcher({
    [BASE + '/issues/' + ISSUE_NUMBER]: jsonResponse({ ...ISSUE_OBJECT, user: { login: 'other-user' } }),
  });
  const loader = createGitHubReviewBundleLoader({ fetchImpl: mock.fetchImpl });
  await assert.rejects(loader.loadReviewBundle(requestPayload()), e => e.code === 'MISSION_ISSUE_NOT_ALLOWED');
});

test('rejects ready, merged, cross-repository or unrelated PR heads', async t => {
  const cases = [
    { ...PULL, draft: false },
    { ...PULL, merged: true },
    { ...PULL, head: { ...PULL.head, ref: 'feature/unrelated' } },
    { ...PULL, head: { ...PULL.head, repo: { full_name: 'fork/other' } } },
  ];
  for (const invalid of cases) {
    const mock = createFetcher({ [BASE + '/pulls/' + PR_NUMBER]: jsonResponse(invalid) });
    const loader = createGitHubReviewBundleLoader({ fetchImpl: mock.fetchImpl });
    await t.test('rejects invalid PR metadata', async () => {
      await assert.rejects(loader.loadReviewBundle(requestPayload()), e => e.code === 'PULL_REQUEST_SCOPE_NOT_ALLOWED');
    });
  }
});

test('rejects changed goal/hash/allowlist drift in persisted mission state', async t => {
  const cases = [
    { ...STATE, issue_number: 99 },
    { ...STATE, goal_hash: 'bad' },
    { ...STATE, goal: 'different goal' },
    { ...STATE, allowed_paths: ['../secret'] },
    { ...STATE, status: 'RUNNING' },
  ];
  for (const invalid of cases) {
    const mock = createFetcher({ [STATE_URL]: stateResponse(invalid) });
    const loader = createGitHubReviewBundleLoader({ fetchImpl: mock.fetchImpl });
    await t.test('rejects invalid mission state', async () => {
      await assert.rejects(loader.loadReviewBundle(requestPayload()), e => e.code === 'MISSION_STATE_NOT_ACCEPTED');
    });
  }
});

test('rejects failed secret-free verification and failed independent Ultra review', async t => {
  const failedVerify = {
    jobs: JOBS.jobs.map(job => job.name === 'verify' ? { ...job, conclusion: 'failure' } : job),
  };
  const failedUltra = {
    jobs: JOBS.jobs.map(job => job.name === 'review' ? {
      ...job, steps: [{ name: 'Independent Nemotron audit and autonomous continuation', conclusion: 'failure' }],
    } : job),
  };
  for (const invalidJobs of [failedVerify, failedUltra]) {
    const mock = createFetcher({ [JOBS_URL]: jsonResponse(invalidJobs) });
    const loader = createGitHubReviewBundleLoader({ fetchImpl: mock.fetchImpl });
    await t.test('rejects unsuccessful verification/review job', async () => {
      await assert.rejects(loader.loadReviewBundle(requestPayload()));
    });
  }
});

test('rejects altered handoff metadata, incomplete Ultra criteria, and a failed test report', async t => {
  const cases = [
    { state: { ...STATE, post_review_handoff: { ...STATE.post_review_handoff, pull_request_number: 99 } }, code: 'DRAFT_HANDOFF_NOT_VERIFIED' },
    { state: { ...STATE, last_review: { ...STATE.last_review, acceptance_criteria: STATE.last_review.acceptance_criteria.map((item, i) => i === 0 ? { ...item, status: 'partial' } : item) } }, code: 'ULTRA_REVIEW_NOT_ACCEPTED' },
    { state: { ...STATE, last_test_status: 'FAIL' }, code: 'MISSION_STATE_NOT_ACCEPTED' },
  ];
  for (const item of cases) {
    const mock = createFetcher({ [STATE_URL]: stateResponse(item.state) });
    const loader = createGitHubReviewBundleLoader({ fetchImpl: mock.fetchImpl });
    await t.test('rejects incomplete mission evidence', async () => {
      await assert.rejects(loader.loadReviewBundle(requestPayload()), e => e.code === item.code);
    });
  }
});

test('rejects secret-looking verification report before Codex receives the bundle', async () => {
  const invalidState = { ...STATE, last_test_report: 'token=ghp_' + 'A'.repeat(32) };
  const mock = createFetcher({ [STATE_URL]: stateResponse(invalidState) });
  const loader = createGitHubReviewBundleLoader({ fetchImpl: mock.fetchImpl });
  await assert.rejects(loader.loadReviewBundle(requestPayload()), e => e.code === 'SECRET_LIKE_CONTENT_BLOCKED');
});

test('rejects oversized and non-JSON GitHub evidence responses', async t => {
  const oversized = createFetcher({
    [BASE + '/issues/' + ISSUE_NUMBER]: textResponse('x'.repeat(512 * 1024 + 1)),
  });
  const badJson = createFetcher({
    [BASE + '/issues/' + ISSUE_NUMBER]: textResponse('{bad'),
  });
  const loaderA = createGitHubReviewBundleLoader({ fetchImpl: oversized.fetchImpl });
  const loaderB = createGitHubReviewBundleLoader({ fetchImpl: badJson.fetchImpl });
  await t.test('oversized response rejected', async () => {
    await assert.rejects(loaderA.loadReviewBundle(requestPayload()), e => e.code === 'GITHUB_EVIDENCE_TOO_LARGE');
  });
  await t.test('invalid JSON rejected', async () => {
    await assert.rejects(loaderB.loadReviewBundle(requestPayload()), e => e.code === 'GITHUB_EVIDENCE_JSON_INVALID');
  });
});

test('uses only fixed public GitHub API routes without Authorization or redirect following', async () => {
  const mock = createFetcher();
  const loader = createGitHubReviewBundleLoader({ fetchImpl: mock.fetchImpl });
  await loader.loadReviewBundle(requestPayload());
  assert.ok(mock.calls.every(call => call.url.startsWith(BASE + '/')));
  assert.ok(mock.calls.every(call => call.options.redirect === 'error'));
  assert.ok(mock.calls.every(call =>
    !Object.keys(call.options.headers).some(key => key.toLowerCase() === 'authorization')));
});

test('rejects any PR path outside the persisted mission allowlist', async () => {
  const wrongFiles = jsonResponse([{ filename: '.auto-agent/runs/' + ISSUE_NUMBER + '/state.json' }, { filename: 'README.md' }]);
  const mock = createFetcher({ [BASE + '/pulls/' + PR_NUMBER + '/files?per_page=100']: wrongFiles });
  const loader = createGitHubReviewBundleLoader({ fetchImpl: mock.fetchImpl });
  await assert.rejects(loader.loadReviewBundle(requestPayload()), e => e.code === 'MISSION_PATH_ALLOWLIST_MISMATCH');
});

test('accepts a bounded issue-comment continuation run when all evidence jobs succeed', async () => {
  const continuationRun = { ...RUN_RECORD, event: 'issue_comment' };
  const mock = createFetcher({ [BASE + '/actions/runs/' + RUN]: jsonResponse(continuationRun) });
  const loader = createGitHubReviewBundleLoader({ fetchImpl: mock.fetchImpl });
  const bundle = await loader.loadReviewBundle(requestPayload());
  assert.equal(bundle.verification.status, 'SUCCESS');
});