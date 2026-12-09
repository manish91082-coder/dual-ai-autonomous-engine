'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  PROTOCOL_VERSION, MAX_FRAME_BYTES, NativeProtocolError, ReplayGuard,
  encodeFrame, decodeFrame, validateRequest, makeErrorResponse,
  makeHealthResponse, makeReviewResponse,
} = require('../native-messaging-protocol.cjs');
const REQUEST_ID = 'a4c8d6e2-5b1f-4c8a-9d3e-2a7b6c5d4e3f';
const HEAD_SHA = '0123456789abcdef0123456789abcdef01234567';
const NOW = 1796823000000;
function request(action = 'health', payload = {}) {
  return { protocolVersion: PROTOCOL_VERSION, requestId: REQUEST_ID, issuedAtMs: NOW, action, payload };
}
function errorCode(fn, expected) {
  assert.throws(fn, error => error instanceof NativeProtocolError && error.code === expected);
}
test('Native Messaging frame uses little-endian length prefix and round-trips JSON', () => {
  const frame = encodeFrame({ ok: true, value: 'hello' });
  assert.equal(frame.readUInt32LE(0), frame.length - 4);
  assert.deepEqual(decodeFrame(frame), { ok: true, value: 'hello' });
});
test('frame decoder rejects truncated header, truncated payload and trailing bytes', () => {
  errorCode(() => decodeFrame(Buffer.from([1, 2, 3])), 'INVALID_FRAME');
  const frame = encodeFrame({ ok: true });
  errorCode(() => decodeFrame(frame.subarray(0, frame.length - 1)), 'INVALID_FRAME');
  errorCode(() => decodeFrame(Buffer.concat([frame, Buffer.from([0])])), 'INVALID_FRAME');
});
test('frame decoder rejects oversized and invalid UTF-8 payloads before parsing', () => {
  const header = Buffer.alloc(4); header.writeUInt32LE(MAX_FRAME_BYTES + 1, 0);
  errorCode(() => decodeFrame(header), 'INVALID_FRAME');
  errorCode(() => decodeFrame(Buffer.from([4, 0, 0, 0, 0xff, 0xff, 0xff, 0xff])), 'INVALID_FRAME');
});
test('valid health request is accepted with exact schema only', () => {
  const replay = new ReplayGuard({ now: () => NOW });
  assert.deepEqual(validateRequest(decodeFrame(encodeFrame(request())), { now: () => NOW, replayGuard: replay }), request());
});
test('valid review request is pinned to issue, PR head SHA and bounded cycle', () => {
  const value = request('review_mission', { issueNumber: 37, pullRequestNumber: 39, headSha: HEAD_SHA, reviewCycle: 1 });
  const decoded = validateRequest(value, { now: () => NOW });
  assert.equal(decoded.payload.issueNumber, 37);
  assert.equal(decoded.payload.pullRequestNumber, 39);
  assert.equal(decoded.payload.headSha, HEAD_SHA);
  assert.equal(decoded.payload.reviewCycle, 1);
});
test('unknown action and unsupported protocol are rejected', () => {
  errorCode(() => validateRequest({ ...request(), action: 'run_shell' }, { now: () => NOW }), 'UNSUPPORTED_ACTION');
  errorCode(() => validateRequest({ ...request(), protocolVersion: 2 }, { now: () => NOW }), 'UNSUPPORTED_PROTOCOL');
});
test('stale requests and malformed request IDs are rejected', () => {
  errorCode(() => validateRequest({ ...request(), issuedAtMs: NOW - 6 * 60 * 1000 }, { now: () => NOW }), 'STALE_REQUEST');
  errorCode(() => validateRequest({ ...request(), requestId: 'not-a-uuid' }, { now: () => NOW }), 'INVALID_REQUEST');
});
test('extra fields and secret/command injection fields are rejected', () => {
  errorCode(() => validateRequest({ ...request(), githubToken: 'DO_NOT_ACCEPT' }, { now: () => NOW }), 'INVALID_REQUEST');
  errorCode(() => validateRequest({ ...request(), payload: { command: 'powershell' } }, { now: () => NOW }), 'INVALID_REQUEST');
  errorCode(() => validateRequest(request('review_mission', {
    issueNumber: 37, pullRequestNumber: 39, headSha: HEAD_SHA, reviewCycle: 1, prompt: 'secret text',
  }), { now: () => NOW }), 'REVIEW_SCOPE_INVALID');
});
test('invalid mission identifiers, SHA and review cycle are rejected', () => {
  const base = { issueNumber: 37, pullRequestNumber: 39, headSha: HEAD_SHA, reviewCycle: 1 };
  errorCode(() => validateRequest(request('review_mission', { ...base, issueNumber: 0 }), { now: () => NOW }), 'REVIEW_SCOPE_INVALID');
  errorCode(() => validateRequest(request('review_mission', { ...base, pullRequestNumber: -1 }), { now: () => NOW }), 'REVIEW_SCOPE_INVALID');
  errorCode(() => validateRequest(request('review_mission', { ...base, headSha: 'not-a-commit' }), { now: () => NOW }), 'REVIEW_SCOPE_INVALID');
  errorCode(() => validateRequest(request('review_mission', { ...base, reviewCycle: 3 }), { now: () => NOW }), 'REVIEW_SCOPE_INVALID');
});
test('replay guard rejects duplicate IDs and expires old IDs only after the replay window', () => {
  let now = NOW; const replay = new ReplayGuard({ now: () => now, ttlMs: 1000, maxEntries: 2 });
  validateRequest(request(), { now: () => now, replayGuard: replay });
  errorCode(() => validateRequest(request(), { now: () => now, replayGuard: replay }), 'REPLAYED_REQUEST');
  now += 1001;
  validateRequest({ ...request(), requestId: 'a4c8d6e2-5b1f-4c8a-9d3e-2a7b6c5d4e30', issuedAtMs: now }, { now: () => now, replayGuard: replay });
});
test('replay cache fails closed instead of evicting still-valid IDs', () => {
  const replay = new ReplayGuard({ now: () => NOW, ttlMs: 60000, maxEntries: 1 });
  validateRequest(request(), { now: () => NOW, replayGuard: replay });
  errorCode(() => validateRequest({ ...request(), requestId: 'b4c8d6e2-5b1f-4c8a-9d3e-2a7b6c5d4e30' }, { now: () => NOW, replayGuard: replay }), 'REPLAY_CACHE_FULL');
});
test('error response contains an allowlisted code only, never diagnostic or secret text', () => {
  assert.deepEqual(makeErrorResponse(REQUEST_ID, 'CREDENTIALS_BLOCKED'), {
    protocolVersion: 1, requestId: REQUEST_ID, ok: false, code: 'CREDENTIALS_BLOCKED',
  });
  errorCode(() => makeErrorResponse(REQUEST_ID, 'private-token-value'), 'INVALID_REQUEST');
  for (const code of ['WSL_UNAVAILABLE', 'CODEX_CONFIG_INVALID', 'CODEX_EXEC_TIMEOUT', 'CODEX_EXEC_FAILED', 'CODEX_OUTPUT_INVALID', 'REVIEW_BUNDLE_INVALID', 'REVIEW_BUNDLE_UNAVAILABLE']) {
    assert.equal(makeErrorResponse(REQUEST_ID, code).code, code);
  }
});
test('health response exposes only non-secret readiness booleans', () => {
  assert.deepEqual(makeHealthResponse(REQUEST_ID, {
    hostVersion: '0.1.0', githubAuthReady: true, codexAuthReady: false,
  }).result, { hostVersion: '0.1.0', githubAuthReady: true, codexAuthReady: false });
  errorCode(() => makeHealthResponse(REQUEST_ID, {
    hostVersion: '0.1.0', githubAuthReady: true, codexAuthReady: false, token: 'NO',
  }), 'INVALID_REQUEST');
});
test('review result echoes exact issue/PR/head pin and bounded evidence references', () => {
  const req = request('review_mission', { issueNumber: 37, pullRequestNumber: 39, headSha: HEAD_SHA, reviewCycle: 1 });
  const response = makeReviewResponse(req, {
    outcome: 'NEEDS_CHANGES', summary: 'One test fixture needs an explicit error assertion.',
    commentUrl: 'https://github.com/manish91082-coder/dual-ai-autonomous-engine/issues/37#issuecomment-1001',
    resumeMarkerPosted: true, alreadyPublished: false,
    commentUrl: 'https://github.com/manish91082-coder/dual-ai-autonomous-engine/issues/37#issuecomment-1001',
    resumeMarkerPosted: true, alreadyPublished: false,
    findings: [{ code: 'missing_negative_test', severity: 'medium',
      file: 'native-host/tests/example.test.cjs',
      evidenceRef: 'https://github.com/manish91082-coder/dual-ai-autonomous-engine/pull/39' }],
  });
  assert.equal(response.result.issueNumber, 37);
  assert.equal(response.result.pullRequestNumber, 39);
  assert.equal(response.result.headSha, HEAD_SHA);
  assert.equal(response.result.outcome, 'NEEDS_CHANGES');
  assert.equal(response.result.resumeMarkerPosted, true);
  assert.equal(response.result.commentUrl, 'https://github.com/manish91082-coder/dual-ai-autonomous-engine/issues/37#issuecomment-1001');
  assert.equal(response.result.resumeMarkerPosted, true);
  assert.equal(response.result.commentUrl, 'https://github.com/manish91082-coder/dual-ai-autonomous-engine/issues/37#issuecomment-1001');
});
test('review result rejects path traversal, non-GitHub evidence URL and excess findings', () => {
  const req = request('review_mission', { issueNumber: 37, pullRequestNumber: 39, headSha: HEAD_SHA, reviewCycle: 1 });
  const base = { outcome: 'PASS', summary: 'Verified.', findings: [], commentUrl: 'https://github.com/manish91082-coder/dual-ai-autonomous-engine/issues/37#issuecomment-1001', resumeMarkerPosted: false, alreadyPublished: false };
  errorCode(() => makeReviewResponse(req, { ...base, findings: [{
    code: 'unsafe_path', severity: 'high', file: '../secret.txt', evidenceRef: null }] }), 'INVALID_REQUEST');
  errorCode(() => makeReviewResponse(req, { ...base, findings: [{
    code: 'external', severity: 'high', file: null, evidenceRef: 'https://evil.example/token' }] }), 'INVALID_REQUEST');
  errorCode(() => makeReviewResponse(req, { ...base, findings: Array(31).fill({
    code: 'too_many', severity: 'low', file: null, evidenceRef: null }) }), 'INVALID_REQUEST');
});
