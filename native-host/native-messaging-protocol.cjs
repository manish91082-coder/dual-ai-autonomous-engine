'use strict';
const { TextDecoder } = require('node:util');
const PROTOCOL_VERSION = 1;
const MAX_FRAME_BYTES = 128 * 1024;
const MAX_REQUEST_AGE_MS = 5 * 60 * 1000;
const MAX_REPLAY_ENTRIES = 1024;
const REPLAY_TTL_MS = 10 * 60 * 1000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA_RE = /^[0-9a-f]{40}$/i;
const ACTIONS = new Set(['health', 'review_mission']);
const ERROR_CODES = new Set([
  'INVALID_FRAME', 'INVALID_REQUEST', 'UNSUPPORTED_PROTOCOL', 'STALE_REQUEST',
  'REPLAYED_REQUEST', 'REPLAY_CACHE_FULL', 'UNSUPPORTED_ACTION', 'REVIEW_SCOPE_INVALID',
  'CREDENTIALS_BLOCKED', 'CODEX_AUTH_BLOCKED', 'CODEX_QUOTA_EXHAUSTED',
  'REVIEW_BLOCKED', 'INTERNAL_ERROR',
  'WSL_UNAVAILABLE', 'CODEX_CONFIG_INVALID', 'CODEX_EXEC_TIMEOUT', 'CODEX_EXEC_FAILED',
  'CODEX_OUTPUT_INVALID', 'REVIEW_BUNDLE_INVALID', 'REVIEW_BUNDLE_UNAVAILABLE',
]);
class NativeProtocolError extends Error {
  constructor(code) { super(code); this.name = 'NativeProtocolError'; this.code = code; }
}
function fail(code) { throw new NativeProtocolError(code); }
function exactKeys(value, expected) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const actual = Object.keys(value).sort();
  const wanted = expected.slice().sort();
  return actual.length === wanted.length && actual.every((key, index) => key === wanted[index]);
}
function encodeFrame(value) {
  let json;
  try { json = Buffer.from(JSON.stringify(value), 'utf8'); } catch { fail('INVALID_FRAME'); }
  if (!json.length || json.length > MAX_FRAME_BYTES) fail('INVALID_FRAME');
  const header = Buffer.allocUnsafe(4);
  header.writeUInt32LE(json.length, 0);
  return Buffer.concat([header, json]);
}
function decodeFrame(frame) {
  if (!Buffer.isBuffer(frame) || frame.length < 4) fail('INVALID_FRAME');
  const declaredLength = frame.readUInt32LE(0);
  if (declaredLength < 2 || declaredLength > MAX_FRAME_BYTES) fail('INVALID_FRAME');
  if (frame.length !== declaredLength + 4) fail('INVALID_FRAME');
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(frame.subarray(4)); } catch { fail('INVALID_FRAME'); }
  try {
    const value = JSON.parse(text);
    if (!value || typeof value !== 'object' || Array.isArray(value)) fail('INVALID_REQUEST');
    return value;
  } catch (error) {
    if (error instanceof NativeProtocolError) throw error;
    fail('INVALID_FRAME');
  }
}
class ReplayGuard {
  constructor({ now = () => Date.now(), maxEntries = MAX_REPLAY_ENTRIES, ttlMs = REPLAY_TTL_MS } = {}) {
    this.now = now; this.maxEntries = maxEntries; this.ttlMs = ttlMs; this.seen = new Map();
  }
  accept(requestId) {
    const nowMs = this.now();
    for (const [id, createdAt] of this.seen) if (nowMs - createdAt > this.ttlMs) this.seen.delete(id);
    if (this.seen.has(requestId)) fail('REPLAYED_REQUEST');
    if (this.seen.size >= this.maxEntries) fail('REPLAY_CACHE_FULL');
    this.seen.set(requestId, nowMs);
    return true;
  }
  clear() { this.seen.clear(); }
}
function validateRequest(value, { now = () => Date.now(), replayGuard } = {}) {
  if (!exactKeys(value, ['protocolVersion', 'requestId', 'issuedAtMs', 'action', 'payload'])) fail('INVALID_REQUEST');
  if (value.protocolVersion !== PROTOCOL_VERSION) fail('UNSUPPORTED_PROTOCOL');
  if (typeof value.requestId !== 'string' || !UUID_RE.test(value.requestId)) fail('INVALID_REQUEST');
  if (!Number.isSafeInteger(value.issuedAtMs)) fail('INVALID_REQUEST');
  if (Math.abs(now() - value.issuedAtMs) > MAX_REQUEST_AGE_MS) fail('STALE_REQUEST');
  if (typeof value.action !== 'string' || !ACTIONS.has(value.action)) fail('UNSUPPORTED_ACTION');
  if (value.action === 'health') {
    if (!exactKeys(value.payload, [])) fail('INVALID_REQUEST');
  } else if (value.action === 'review_mission') {
    if (!exactKeys(value.payload, ['issueNumber', 'pullRequestNumber', 'headSha', 'reviewCycle'])) fail('REVIEW_SCOPE_INVALID');
    const { issueNumber, pullRequestNumber, headSha, reviewCycle } = value.payload;
    if (!Number.isSafeInteger(issueNumber) || issueNumber < 1 ||
        !Number.isSafeInteger(pullRequestNumber) || pullRequestNumber < 1 ||
        typeof headSha !== 'string' || !SHA_RE.test(headSha) ||
        !Number.isInteger(reviewCycle) || reviewCycle < 1 || reviewCycle > 2) fail('REVIEW_SCOPE_INVALID');
  }
  if (replayGuard) replayGuard.accept(value.requestId);
  return Object.freeze({
    protocolVersion: PROTOCOL_VERSION, requestId: value.requestId,
    issuedAtMs: value.issuedAtMs, action: value.action,
    payload: Object.freeze({ ...value.payload }),
  });
}
function makeErrorResponse(requestId, code) {
  if (requestId !== null && requestId !== undefined && (typeof requestId !== 'string' || !UUID_RE.test(requestId))) fail('INVALID_REQUEST');
  if (!ERROR_CODES.has(code)) fail('INVALID_REQUEST');
  return { protocolVersion: PROTOCOL_VERSION, requestId: requestId || null, ok: false, code };
}
function makeHealthResponse(requestId, status) {
  if (typeof requestId !== 'string' || !UUID_RE.test(requestId)) fail('INVALID_REQUEST');
  if (!exactKeys(status, ['hostVersion', 'githubAuthReady', 'codexAuthReady'])) fail('INVALID_REQUEST');
  if (typeof status.hostVersion !== 'string' || status.hostVersion.length > 32 ||
      typeof status.githubAuthReady !== 'boolean' || typeof status.codexAuthReady !== 'boolean') fail('INVALID_REQUEST');
  return {
    protocolVersion: PROTOCOL_VERSION, requestId, ok: true,
    result: { hostVersion: status.hostVersion, githubAuthReady: status.githubAuthReady, codexAuthReady: status.codexAuthReady },
  };
}
function makeReviewResponse(request, report) {
  if (!request || request.action !== 'review_mission') fail('INVALID_REQUEST');
  if (!exactKeys(report, ['outcome', 'summary', 'findings', 'commentUrl', 'resumeMarkerPosted', 'alreadyPublished'])) fail('INVALID_REQUEST');
  if (!['PASS', 'NEEDS_CHANGES', 'BLOCKED'].includes(report.outcome)) fail('INVALID_REQUEST');
  if (typeof report.summary !== 'string' || report.summary.length > 4000) fail('INVALID_REQUEST');
  if (!Array.isArray(report.findings) || report.findings.length > 30) fail('INVALID_REQUEST');
  const issueNumber = request.payload.issueNumber;
  const commentPattern = new RegExp('^https://github\\.com/manish91082-coder/dual-ai-autonomous-engine/issues/' + issueNumber + '#issuecomment-[0-9]+$');
  if (typeof report.commentUrl !== 'string' || !commentPattern.test(report.commentUrl) ||
      typeof report.resumeMarkerPosted !== 'boolean' || typeof report.alreadyPublished !== 'boolean') fail('INVALID_REQUEST');
  if (report.resumeMarkerPosted && (report.outcome !== 'NEEDS_CHANGES' || request.payload.reviewCycle !== 1)) fail('INVALID_REQUEST');
  if (report.outcome !== 'NEEDS_CHANGES' && report.resumeMarkerPosted) fail('INVALID_REQUEST');
  const findings = report.findings.map(finding => {
    if (!exactKeys(finding, ['code', 'severity', 'file', 'evidenceRef'])) fail('INVALID_REQUEST');
    if (typeof finding.code !== 'string' || !/^[a-z0-9_]{1,48}$/.test(finding.code)) fail('INVALID_REQUEST');
    if (!['info', 'low', 'medium', 'high', 'critical'].includes(finding.severity)) fail('INVALID_REQUEST');
    if (finding.file !== null && (typeof finding.file !== 'string' || finding.file.length > 240 ||
        finding.file.startsWith('/') || finding.file.includes('..') || finding.file.includes('\\'))) fail('INVALID_REQUEST');
    if (finding.evidenceRef !== null) {
      if (typeof finding.evidenceRef !== 'string') fail('INVALID_REQUEST');
      if (finding.evidenceRef.length > 240) fail('INVALID_REQUEST');
      const githubEvidence = finding.evidenceRef.startsWith('https://github.com/');
      const apiEvidence = finding.evidenceRef.startsWith('https://api.github.com/');
      if (!githubEvidence && !apiEvidence) fail('INVALID_REQUEST');
    }
    return { code: finding.code, severity: finding.severity, file: finding.file, evidenceRef: finding.evidenceRef };
  });
  return {
    protocolVersion: PROTOCOL_VERSION, requestId: request.requestId, ok: true,
    result: {
      outcome: report.outcome, issueNumber, pullRequestNumber: request.payload.pullRequestNumber,
      headSha: request.payload.headSha, summary: report.summary, findings,
      commentUrl: report.commentUrl, resumeMarkerPosted: report.resumeMarkerPosted,
      alreadyPublished: report.alreadyPublished,
    },
  };
}
module.exports = {
  PROTOCOL_VERSION, MAX_FRAME_BYTES, NativeProtocolError, ReplayGuard,
  encodeFrame, decodeFrame, validateRequest, makeErrorResponse,
  makeHealthResponse, makeReviewResponse,
};
