'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createGitHubReviewCommentPublisher, reviewMarker, buildComment } = require('../github-review-comment-publisher.cjs');
const owner = 'manish91082-coder';
const repo = 'dual-ai-autonomous-engine';
const bot = 'dual-ai-studio[bot]';
const issue = 37;
const pr = 46;
const sha = '1234567890abcdef1234567890abcdef12345678';
const url = 'https://github.com/' + owner + '/' + repo + '/issues/' + issue + '#issuecomment-1001';
const payload = { issueNumber: issue, pullRequestNumber: pr, headSha: sha, reviewCycle: 1 };
const pass = { outcome: 'PASS', summary: 'Evidence is complete.', findings: [] };
const needs = {
  outcome: 'NEEDS_CHANGES',
  summary: 'Two actionable issues require correction.',
  findings: [{ code: 'missing_test', severity: 'medium', file: 'native-host/runtime.cjs', evidenceRef: 'https://github.com/' + owner + '/' + repo + '/pull/46' }],
};
function response(value, status = 200) {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(value) };
}
function setup(options = {}) {
  const calls = [];
  const provider = { getInstallationToken: async () => options.token === undefined ? 'ghs_FAKE_INSTALLATION_TOKEN' : options.token };
  const fetchImpl = async (requestUrl, init) => {
    calls.push({ url: String(requestUrl), init });
    if (init.method === 'GET') return response(options.existing || []);
    return response(options.post || { id: 1001, html_url: url, user: { login: bot, type: 'Bot' } }, 201);
  };
  return { calls, publisher: createGitHubReviewCommentPublisher({ tokenProvider: provider, appBotLogin: bot, fetchImpl }) };
}

test('PASS review is posted without a resume marker', async () => {
  const s = setup();
  const result = await s.publisher.publish(payload, pass);
  assert.equal(result.commentUrl, url);
  assert.equal(result.resumeScheduled, false);
  const post = s.calls.find(x => x.init.method === 'POST');
  const body = JSON.parse(post.init.body).body;
  assert.equal(body.startsWith('<!-- AUTO-AGENT-RESUME -->'), false);
  assert.ok(body.includes(reviewMarker(payload)));
});
test('NEEDS_CHANGES on cycle one posts the bounded resume marker', async () => {
  const s = setup();
  const result = await s.publisher.publish(payload, needs);
  assert.equal(result.resumeScheduled, true);
  const post = s.calls.find(x => x.init.method === 'POST');
  assert.ok(JSON.parse(post.init.body).body.startsWith('<!-- AUTO-AGENT-RESUME -->'));
});
test('NEEDS_CHANGES on cycle two is recorded without a further resume', async () => {
  const s = setup();
  const result = await s.publisher.publish({ ...payload, reviewCycle: 2 }, needs);
  assert.equal(result.resumeScheduled, false);
  const post = s.calls.find(x => x.init.method === 'POST');
  assert.ok(JSON.parse(post.init.body).body.includes('budget exhausted'));
});
test('reuses an existing idempotency comment without posting twice', async () => {
  const comment = buildComment(payload, needs);
  const s = setup({ existing: [{ body: comment.body, html_url: url, user: { login: bot, type: 'Bot' } }] });
  const result = await s.publisher.publish(payload, needs);
  assert.equal(result.alreadyPublished, true);
  assert.equal(result.resumeScheduled, true);
  assert.equal(s.calls.some(x => x.init.method === 'POST'), false);
});
test('rejects an existing marker from a different actor', async () => {
  const comment = buildComment(payload, pass);
  const s = setup({ existing: [{ body: comment.body, html_url: url, user: { login: 'other[bot]', type: 'Bot' } }] });
  await assert.rejects(s.publisher.publish(payload, pass), e => e.code === 'GITHUB_REVIEW_MARKER_CONFLICT');
});
test('rejects invalid scopes and malformed reports before API writes', async t => {
  const cases = [
    [{ ...payload, headSha: 'bad' }, pass, 'REVIEW_SCOPE_INVALID'],
    [payload, { ...pass, findings: [{ code: 'unexpected' }] }, 'CODEX_OUTPUT_INVALID'],
    [payload, { ...needs, findings: [{ ...needs.findings[0], file: '../secret' }] }, 'CODEX_OUTPUT_INVALID'],
  ];
  for (const [p, report, code] of cases) {
    const s = setup();
    await t.test(code, async () => {
      await assert.rejects(s.publisher.publish(p, report), e => e.code === code);
      assert.equal(s.calls.length, 0);
    });
  }
});
test('does not return the installation token in the result or public comment body', async () => {
  const s = setup();
  const result = await s.publisher.publish(payload, pass);
  assert.equal(JSON.stringify(result).includes('ghs_FAKE'), false);
  const post = s.calls.find(x => x.init.method === 'POST');
  assert.equal(post.init.body.includes('ghs_FAKE'), false);
  assert.ok(post.init.headers.Authorization.includes('ghs_FAKE'));
});
test('rejects unavailable installation tokens before any GitHub comment request', async () => {
  const s = setup({ token: '' });
  await assert.rejects(s.publisher.publish(payload, pass), e => e.code === 'GITHUB_APP_AUTH_BLOCKED');
  assert.equal(s.calls.length, 0);
});
test('rejects a POST response that is not the expected GitHub App bot', async () => {
  const s = setup({ post: { id: 1001, html_url: url, user: { login: 'wrong[bot]', type: 'Bot' } } });
  await assert.rejects(s.publisher.publish(payload, pass), e => e.code === 'GITHUB_REVIEW_PUBLISH_UNVERIFIED');
});
