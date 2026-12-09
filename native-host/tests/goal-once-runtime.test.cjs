'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { PassThrough } = require('node:stream');
const { encodeFrame, decodeFrame } = require('../native-messaging-protocol.cjs');
const { createGoalOnceRuntime, validateRuntimeConfig, defaultRuntimeConfigPath, createProductionNativeHost } = require('../goal-once-runtime.cjs');

const CONFIG = {
  schemaVersion: 1, appId: '123456', installationId: 234567, repositoryId: 345678,
  owner: 'manish91082-coder', repository: 'dual-ai-autonomous-engine',
  appBotLogin: 'dual-ai-studio[bot]', wslDistribution: 'Ubuntu',
  codexPath: '/home/dual-ai/.local/bin/codex',
};
const PAYLOAD = { issueNumber: 37, pullRequestNumber: 46, headSha: 'a'.repeat(40), reviewCycle: 1 };
const REPORT = { outcome: 'NEEDS_CHANGES', summary: 'One fix is needed.', findings: [{ code: 'missing_test', severity: 'medium', file: 'native-host/runtime.cjs', evidenceRef: 'https://github.com/manish91082-coder/dual-ai-autonomous-engine/pull/46' }] };

function createDeps(overrides = {}) {
  const calls = [];
  const credentialStore = { readPrivateKey: async () => 'FAKE_PRIVATE_KEY_MATERIAL' };
  const tokenProvider = {
    getInstallationToken: async () => {
      calls.push('token');
      if (overrides.tokenError) { const e = new Error('hidden'); e.code = overrides.tokenError; throw e; }
      return 'ghs_FAKE_INSTALLATION_TOKEN';
    },
    getStatus: () => ({ ready: true }),
  };
  const bundleLoader = { loadReviewBundle: async p => { calls.push(['bundle', p]); return { schemaVersion: 1 }; } };
  const codexAdapter = { reviewMission: async p => { calls.push(['codex', p]); if (overrides.codexError) { const e = new Error('hidden'); e.code = overrides.codexError; throw e; } return REPORT; } };
  const publisher = { publish: async (p, r) => { calls.push(['publish', p, r]); if (overrides.publishError) { const e = new Error('hidden'); e.code = overrides.publishError; throw e; } return { commentUrl: 'https://github.com/manish91082-coder/dual-ai-autonomous-engine/issues/37#issuecomment-99', resumeScheduled: true, alreadyPublished: false }; } };
  const runtime = createGoalOnceRuntime({
    config: CONFIG, credentialStore, tokenProvider, bundleLoader, codexAdapter, publisher,
    codexAuthProbe: async () => true,
  });
  return { runtime, calls };
}

test('runtime config accepts only non-secret fixed repository/bootstrap fields', () => {
  assert.equal(validateRuntimeConfig(CONFIG).repository, 'dual-ai-autonomous-engine');
  assert.throws(() => validateRuntimeConfig({ ...CONFIG, privateKey: 'never-allow-secret' }), e => e.code === 'RUNTIME_CONFIG_INVALID');
  assert.throws(() => validateRuntimeConfig({ ...CONFIG, repository: 'other-repo' }), e => e.code === 'RUNTIME_CONFIG_INVALID');
  assert.throws(() => validateRuntimeConfig({ ...CONFIG, codexPath: '/tmp/../arbitrary' }), e => e.code === 'RUNTIME_CONFIG_INVALID');
});
test('runtime runs Codex review, then publishes the sanitized review without returning any installation token', async () => {
  const s = createDeps();
  const result = await s.runtime.reviewMission(PAYLOAD);
  assert.equal(result.outcome, 'NEEDS_CHANGES');
  assert.equal(result.resumeMarkerPosted, true);
  assert.equal(result.alreadyPublished, false);
  assert.equal(s.calls.some(c => Array.isArray(c) && c[0] === 'codex'), true);
  assert.equal(s.calls.some(c => Array.isArray(c) && c[0] === 'publish'), true);
  assert.equal(JSON.stringify(result).includes('ghs_FAKE'), false);
  assert.equal(JSON.stringify(result).includes('FAKE_PRIVATE_KEY'), false);
});
test('health exposes only readiness booleans and host version', async () => {
  const s = createDeps();
  const health = await s.runtime.getHealth();
  assert.deepEqual(health, { hostVersion: '0.2.0', githubAuthReady: true, codexAuthReady: true });
});
test('missing GitHub App credential maps to a redacted CREDENTIALS_BLOCKED state', async () => {
  const s = createDeps({ tokenError: 'GITHUB_APP_PRIVATE_KEY_UNAVAILABLE' });
  await assert.rejects(s.runtime.reviewMission(PAYLOAD), e => e.code === 'CREDENTIALS_BLOCKED');
});
test('Codex quota/auth states are preserved without a paid fallback', async t => {
  for (const code of ['CODEX_AUTH_BLOCKED', 'CODEX_QUOTA_EXHAUSTED']) {
    const s = createDeps({ codexError: code });
    await t.test(code, async () => {
      await assert.rejects(s.runtime.reviewMission(PAYLOAD), e => e.code === code);
      assert.equal(s.calls.some(c => Array.isArray(c) && c[0] === 'publish'), false);
    });
  }
});
test('GitHub publisher failure pauses review without leaking private details', async () => {
  const s = createDeps({ publishError: 'GITHUB_APP_AUTH_BLOCKED' });
  await assert.rejects(s.runtime.reviewMission(PAYLOAD), e => e.code === 'CREDENTIALS_BLOCKED');
});
test('default configuration path remains under the current user install', () => {
  assert.equal(defaultRuntimeConfigPath({ LOCALAPPDATA: 'C:\\Users\\owner\\AppData\\Local' }),
    'C:\\Users\\owner\\AppData\\Local\\Programs\\Dual AI Studio\\Native Host\\runtime-config.json');
});
test('production host remains fail-closed when bootstrap configuration is absent', async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const chunks = [];
  output.on('data', c => chunks.push(Buffer.from(c)));
  const created = createProductionNativeHost({
    input, output, env: {}, fsImpl: { statSync() { throw new Error('not found'); } },
  });
  assert.equal(created.configured, false);
  const request = { protocolVersion: 1, requestId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', issuedAtMs: Date.now(), action: 'health', payload: {} };
  input.end(encodeFrame(request));
  await created.host.done;
  const frame = Buffer.concat(chunks);
  const length = frame.readUInt32LE(0);
  const response = decodeFrame(frame.subarray(0, length + 4));
  assert.equal(response.ok, true);
  assert.equal(response.result.githubAuthReady, false);
  assert.equal(response.result.codexAuthReady, false);
});

test('configured production host uses injected credential and Codex health adapters', async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const chunks = [];
  output.on('data', c => chunks.push(Buffer.from(c)));
  const tokenProvider = { getInstallationToken: async () => 'ghs_FAKE_INSTALLATION_TOKEN' };
  const created = createProductionNativeHost({
    input, output, config: CONFIG,
    credentialStore: { readPrivateKey: async () => 'TEST_PRIVATE_KEY_ONLY' },
    tokenProvider,
    bundleLoader: { loadReviewBundle: async () => ({}) },
    codexAdapter: { reviewMission: async () => REPORT },
    publisher: { publish: async () => ({ commentUrl: 'https://github.com/manish91082-coder/dual-ai-autonomous-engine/issues/37#issuecomment-99', resumeScheduled: false, alreadyPublished: false }) },
    codexAuthProbe: async () => true,
  });
  assert.equal(created.configured, true);
  const request = { protocolVersion: 1, requestId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', issuedAtMs: Date.now(), action: 'health', payload: {} };
  input.end(encodeFrame(request));
  await created.host.done;
  const frame = Buffer.concat(chunks);
  const length = frame.readUInt32LE(0);
  const response = decodeFrame(frame.subarray(0, length + 4));
  assert.equal(response.result.githubAuthReady, true);
  assert.equal(response.result.codexAuthReady, true);
  assert.equal(response.result.hostVersion, '0.2.0');
});
