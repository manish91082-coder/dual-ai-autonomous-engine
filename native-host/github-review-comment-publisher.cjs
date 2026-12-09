'use strict';
const API_ROOT = 'https://api.github.com';
const REPO = 'manish91082-coder/dual-ai-autonomous-engine';
const MAX_BYTES = 24 * 1024;
class ReviewPublishError extends Error {
  constructor(code) { super(code); this.name = 'ReviewPublishError'; this.code = code; }
}
function fail(code) { throw new ReviewPublishError(code); }
function validPayload(p) {
  if (!p || !Number.isSafeInteger(p.issueNumber) || p.issueNumber < 1 ||
      !Number.isSafeInteger(p.pullRequestNumber) || p.pullRequestNumber < 1 ||
      typeof p.headSha !== 'string' || !/^[a-f0-9]{40}$/i.test(p.headSha) ||
      !Number.isInteger(p.reviewCycle) || p.reviewCycle < 1 || p.reviewCycle > 2) fail('REVIEW_SCOPE_INVALID');
}
function validBot(name) { return typeof name === 'string' && /^[a-z0-9][a-z0-9-]{0,38}\[bot\]$/.test(name); }
function validateReport(r) {
  if (!r || !['PASS', 'NEEDS_CHANGES', 'BLOCKED'].includes(r.outcome) ||
      typeof r.summary !== 'string' || r.summary.length > 4000 ||
      !Array.isArray(r.findings) || r.findings.length > 30) fail('CODEX_OUTPUT_INVALID');
  if (r.outcome === 'PASS' && r.findings.length) fail('CODEX_OUTPUT_INVALID');
  if (r.outcome === 'NEEDS_CHANGES' && !r.findings.length) fail('CODEX_OUTPUT_INVALID');
  for (const f of r.findings) {
    if (!f || typeof f.code !== 'string' || !/^[a-z0-9_]{1,48}$/.test(f.code) ||
        !['info', 'low', 'medium', 'high', 'critical'].includes(f.severity) ||
        (f.file !== null && (typeof f.file !== 'string' || f.file.length > 240 || f.file.startsWith('/') || f.file.includes('..') || f.file.includes('\\'))) ||
        (f.evidenceRef !== null && (typeof f.evidenceRef !== 'string' || f.evidenceRef.length > 240 ||
          !f.evidenceRef.startsWith('https://github.com/' + REPO + '/')))) fail('CODEX_OUTPUT_INVALID');
  }
}
function reviewMarker(p) {
  return '<!-- DUAL-AI-CODEX-REVIEW:' + p.issueNumber + ':' + p.pullRequestNumber + ':' + p.headSha.toLowerCase() + ':' + p.reviewCycle + ' -->';
}
function buildComment(p, r) {
  const resume = r.outcome === 'NEEDS_CHANGES' && p.reviewCycle < 2;
  const lines = [];
  if (resume) lines.push('<!-- AUTO-AGENT-RESUME -->');
  lines.push(reviewMarker(p));
  lines.push('**Dual AI Studio independent Codex review**');
  lines.push('- Outcome: ' + r.outcome);
  lines.push('- Issue: #' + p.issueNumber);
  lines.push('- PR: #' + p.pullRequestNumber);
  lines.push('- Head: ' + p.headSha);
  lines.push('- Review cycle: ' + p.reviewCycle + '/2');
  lines.push('');
  lines.push('**Summary**');
  lines.push(JSON.stringify(r.summary));
  lines.push('');
  lines.push('**Findings**');
  lines.push(JSON.stringify(r.findings));
  if (r.outcome === 'NEEDS_CHANGES' && p.reviewCycle === 2) {
    lines.push('Automatic review-cycle budget exhausted; owner review is required.');
  }
  lines.push('');
  lines.push('This review does not approve, merge or deploy.');
  const body = lines.join('\n');
  if (Buffer.byteLength(body, 'utf8') > MAX_BYTES) fail('GITHUB_COMMENT_TOO_LARGE');
  return { body, resumeScheduled: resume };
}
function createGitHubReviewCommentPublisher(options = {}) {
  const tokenProvider = options.tokenProvider;
  const appBotLogin = options.appBotLogin;
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const timeoutMs = options.requestTimeoutMs || 12000;
  if (!tokenProvider || typeof tokenProvider.getInstallationToken !== 'function') fail('GITHUB_APP_TOKEN_PROVIDER_MISSING');
  if (!validBot(appBotLogin)) fail('GITHUB_APP_BOT_IDENTITY_INVALID');
  if (typeof fetchImpl !== 'function' || !Number.isFinite(timeoutMs) || timeoutMs < 100 || timeoutMs > 30000) {
    fail('GITHUB_FETCH_UNAVAILABLE');
  }
  async function request(method, path, token, payload) {
    if (!path.startsWith('/repos/' + REPO + '/') || path.includes('..') || path.includes('\\')) fail('GITHUB_PATH_NOT_ALLOWED');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(API_ROOT + path, {
        method,
        headers: {
          Authorization: 'Bearer ' + token,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          'Content-Type': 'application/json',
          'User-Agent': 'Dual-AI-Studio-Codex-Review-Publisher/1.0',
        },
        body: payload === undefined ? undefined : JSON.stringify(payload),
        redirect: 'error',
        signal: controller.signal,
      });
      const text = await response.text();
      if (Buffer.byteLength(text, 'utf8') > 256 * 1024) fail('GITHUB_RESPONSE_TOO_LARGE');
      if (!response.ok) {
        if (response.status === 401 || response.status === 403) fail('GITHUB_APP_AUTH_BLOCKED');
        if (response.status === 404) fail('GITHUB_REVIEW_TARGET_NOT_FOUND');
        fail('GITHUB_REVIEW_PUBLISH_FAILED');
      }
      try { return text ? JSON.parse(text) : {}; } catch { fail('GITHUB_RESPONSE_INVALID'); }
    } catch (e) {
      if (e instanceof ReviewPublishError) throw e;
      if (e && e.name === 'AbortError') fail('GITHUB_REQUEST_TIMEOUT');
      fail('GITHUB_REVIEW_NETWORK_ERROR');
    } finally { clearTimeout(timer); }
  }
  async function publish(payload, report) {
    validPayload(payload);
    validateReport(report);
    const token = await tokenProvider.getInstallationToken();
    if (typeof token !== 'string' || token.length < 20 || /\s/.test(token)) fail('GITHUB_APP_AUTH_BLOCKED');
    const marker = reviewMarker(payload);
    const existing = await request('GET', '/repos/' + REPO + '/issues/' + payload.issueNumber + '/comments?per_page=100&sort=created&direction=desc', token);
    if (!Array.isArray(existing)) fail('GITHUB_COMMENTS_INVALID');
    const previous = existing.find(x => typeof x.body === 'string' && x.body.includes(marker));
    if (previous) {
      if (previous.user?.login !== appBotLogin || previous.user?.type !== 'Bot' ||
          typeof previous.html_url !== 'string' ||
          !previous.html_url.startsWith('https://github.com/' + REPO + '/issues/' + payload.issueNumber + '#issuecomment-')) {
        fail('GITHUB_REVIEW_MARKER_CONFLICT');
      }
      return Object.freeze({
        commentUrl: previous.html_url,
        resumeScheduled: previous.body.startsWith('<!-- AUTO-AGENT-RESUME -->'),
        alreadyPublished: true,
      });
    }
    const comment = buildComment(payload, report);
    const created = await request('POST', '/repos/' + REPO + '/issues/' + payload.issueNumber + '/comments', token, { body: comment.body });
    if (created.user?.login !== appBotLogin || created.user?.type !== 'Bot' ||
        typeof created.html_url !== 'string' ||
        !created.html_url.startsWith('https://github.com/' + REPO + '/issues/' + payload.issueNumber + '#issuecomment-')) {
      fail('GITHUB_REVIEW_PUBLISH_UNVERIFIED');
    }
    return Object.freeze({ commentUrl: created.html_url, resumeScheduled: comment.resumeScheduled, alreadyPublished: false });
  }
  return Object.freeze({ publish });
}
module.exports = { ReviewPublishError, validateReport, reviewMarker, buildComment, createGitHubReviewCommentPublisher };
