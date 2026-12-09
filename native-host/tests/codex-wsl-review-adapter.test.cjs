'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const {
  REPOSITORY, validateBundle, validateReport, classifyFailure,
  validateWslConfig, createCodexWslReviewAdapter,
} = require('../codex-wsl-review-adapter.cjs');

const SHA = '0123456789abcdef0123456789abcdef01234567';
const BASE = 'https://github.com/manish91082-coder/dual-ai-autonomous-engine';
const PAYLOAD = { issueNumber: 37, pullRequestNumber: 45, headSha: SHA, reviewCycle: 1 };
function bundle(overrides = {}) {
  return {
    schemaVersion: 1,
    repository: { ...REPOSITORY },
    issue: { number: 37, title: 'Goal-once Native Messaging', contract: 'Public-safe bounded review contract.', url: BASE + '/issues/37' },
    pullRequest: { number: 45, title: 'WSL Codex adapter', headSha: SHA, baseSha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', diff: 'diff --git a/native-host/a.cjs b/native-host/a.cjs\n+const safe = true;\n', url: BASE + '/pull/45' },
    changedFiles: ['native-host/a.cjs'],
    verification: { status: 'SUCCESS', summary: 'Secret-free verifier passed.', url: BASE + '/actions/runs/1001' },
    ultraReview: { status: 'SUCCESS', summary: 'Nemotron Ultra review passed.', url: BASE + '/actions/runs/1002' },
    ...overrides,
  };
}
function report(overrides = {}) {
  return {
    outcome: 'NEEDS_CHANGES',
    summary: 'One source issue needs a negative test.',
    findings: [{ code: 'missing_negative_test', severity: 'medium', file: 'native-host/a.cjs', evidenceRef: BASE + '/pull/45' }],
    ...overrides,
  };
}
function fakeAdapter({ bundleData = bundle(), output = report(), exitCode = 0, stderr = '', delay = 0 } = {}) {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dual-ai-codex-tests-'));
  const calls = { spawn: [], execFile: [] };
  const adapter = createCodexWslReviewAdapter({
    loadReviewBundle: async () => bundleData,
    distribution: 'Ubuntu',
    codexPath: '/home/testuser/.local/bin/codex',
    wslExe: 'C:\\Windows\\System32\\wsl.exe',
    tempRoot,
    env: { SystemRoot: 'C:\\Windows', USERPROFILE: 'C:\\Users\\Test', GITHUB_TOKEN: 'SHOULD_NOT_PASS', NVIDIA_API_KEY: 'SHOULD_NOT_PASS' },
    execFileSyncImpl(file, args, options) {
      calls.execFile.push({ file, args, options });
      const input = args.at(-1);
      if (input.startsWith('/')) return input;
      const drive = input[0].toLowerCase();
      const rest = input.slice(2).replace(/\\/g, '/');
      return '/mnt/' + drive + rest;
    },
    spawnImpl(file, args, options) {
      calls.spawn.push({ file, args, options });
      const child = new EventEmitter();
      child.stdin = new PassThrough();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.kill = () => { child.killed = true; };
      child.stdin.on('finish', () => {
        const outputIndex = args.indexOf('--output-last-message');
        if (exitCode === 0) {
          fs.writeFileSync(wslToHostPath(args[outputIndex + 1]), JSON.stringify(output));
        }
        setTimeout(() => {
          if (stderr) child.stderr.write(stderr);
          child.emit('close', exitCode);
        }, delay);
      });
      return child;
    },
  });
  return { adapter, calls, tempRoot };
}
function wslToHostPath(value) {
  const match = new RegExp('^/mnt/([a-z])/(.*)$', 'i').exec(value);
  if (!match) return value;
  const slash = String.fromCharCode(92);
  return match[1].toUpperCase() + ':' + slash + match[2].split('/').join(slash);
}
function clean(testContext, tempRoot) {
  testContext.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));
}

test('accepts an exact public review bundle pinned to issue, PR, and head SHA', () => {
  const checked = validateBundle(PAYLOAD, bundle());
  assert.equal(checked.pullRequest.headSha, SHA);
  assert.deepEqual(checked.evidenceUrls, [BASE + '/issues/37', BASE + '/pull/45', BASE + '/actions/runs/1001', BASE + '/actions/runs/1002']);
});

test('rejects a stale head, wrong repository, and unapproved evidence URL', () => {
  const stale = bundle(); stale.pullRequest.headSha = 'b'.repeat(40);
  assert.throws(() => validateBundle(PAYLOAD, stale), e => e.code === 'REVIEW_BUNDLE_INVALID');
  const wrong = bundle(); wrong.repository.name = 'other';
  assert.throws(() => validateBundle(PAYLOAD, wrong), e => e.code === 'REVIEW_BUNDLE_INVALID');
  const evil = bundle(); evil.verification.url = 'https://attacker.example/actions/runs/1001';
  assert.throws(() => validateBundle(PAYLOAD, evil), e => e.code === 'REVIEW_BUNDLE_INVALID');
  const wrongRepoRun = bundle(); wrongRepoRun.verification.url = 'https://github.com/someone/other-repo/actions/runs/1001';
  assert.throws(() => validateBundle(PAYLOAD, wrongRepoRun), e => e.code === 'REVIEW_BUNDLE_INVALID');
  const wrongRepoRun = bundle(); wrongRepoRun.verification.url = 'https://github.com/someone/other-repo/actions/runs/1001';
  assert.throws(() => validateBundle(PAYLOAD, wrongRepoRun), e => e.code === 'REVIEW_BUNDLE_INVALID');
});

test('rejects secret-like evidence and path traversal', () => {
  const secret = bundle(); secret.pullRequest.diff += '\n+const token = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";';
  assert.throws(() => validateBundle(PAYLOAD, secret), e => e.code === 'REVIEW_BUNDLE_INVALID');
  const traversal = bundle(); traversal.changedFiles = ['../outside.cjs'];
  assert.throws(() => validateBundle(PAYLOAD, traversal), e => e.code === 'REVIEW_BUNDLE_INVALID');
});

test('Codex report only cites changed files and evidence URLs present in its bundle', () => {
  const checked = validateBundle(PAYLOAD, bundle());
  assert.equal(validateReport(report(), checked).outcome, 'NEEDS_CHANGES');
  assert.throws(() => validateReport(report({ findings: [{ code: 'invented', severity: 'high', file: 'README.md', evidenceRef: BASE + '/pull/45' }] }), checked),
    e => e.code === 'CODEX_OUTPUT_INVALID');
  assert.throws(() => validateReport(report({ findings: [{ code: 'invented', severity: 'high', file: null, evidenceRef: BASE + '/issues/999' }] }), checked),
    e => e.code === 'CODEX_OUTPUT_INVALID');
});

test('blocks before WSL/Codex when fresh verification or Ultra review is not successful', async t => {
  const invalid = bundle(); invalid.verification.status = 'INCOMPLETE';
  const f = fakeAdapter({ bundleData: invalid }); clean(t, f.tempRoot);
  const result = await f.adapter.reviewMission(PAYLOAD);
  assert.equal(result.outcome, 'BLOCKED');
  assert.equal(f.calls.spawn.length, 0);
  assert.equal(f.calls.execFile.length, 0);
});

test('invokes only read-only no-config ephemeral Codex arguments and removes scratch data', async t => {
  const f = fakeAdapter(); clean(t, f.tempRoot);
  const result = await f.adapter.reviewMission(PAYLOAD);
  assert.equal(result.outcome, 'NEEDS_CHANGES');
  assert.equal(f.calls.spawn.length, 1);
  const call = f.calls.spawn[0];
  assert.equal(call.file, 'C:\\Windows\\System32\\wsl.exe');
  assert.deepEqual(call.args.slice(0, 4), ['--distribution', 'Ubuntu', '--exec', '/home/testuser/.local/bin/codex']);
  assert.ok(call.args.includes('--sandbox') && call.args[call.args.indexOf('--sandbox') + 1] === 'read-only');
  assert.ok(call.args.includes('--ask-for-approval') && call.args[call.args.indexOf('--ask-for-approval') + 1] === 'never');
  for (const flag of ['--ignore-user-config', '--ignore-rules', '--ephemeral', '--output-schema', '--output-last-message', '--json', '--skip-git-repo-check']) assert.ok(call.args.includes(flag));
  assert.equal(call.args.at(-1), '-');
  assert.equal(call.args.includes('--dangerously-bypass-approvals-and-sandbox'), false);
  assert.equal(call.options.shell, undefined);
  assert.equal(call.options.env.GITHUB_TOKEN, undefined);
  assert.equal(call.options.env.NVIDIA_API_KEY, undefined);
  assert.equal(fs.readdirSync(f.tempRoot).length, 0);
});

test('WSL path conversion uses execFile arguments with no shell', async t => {
  const f = fakeAdapter(); clean(t, f.tempRoot);
  await f.adapter.reviewMission(PAYLOAD);
  const call = f.calls.execFile[0];
  assert.deepEqual(call.args.slice(0, 4), ['--distribution', 'Ubuntu', '--exec', 'wslpath']);
  assert.equal(call.options.shell, undefined);
  assert.ok(call.options.timeout >= 1000);
});

test('classifies Codex quota/auth and timeout without exposing raw diagnostics', async t => {
  assert.equal(classifyFailure('Usage limit exceeded'), 'CODEX_QUOTA_EXHAUSTED');
  assert.equal(classifyFailure('Authentication required'), 'CODEX_AUTH_BLOCKED');
  assert.equal(classifyFailure('anything', true), 'CODEX_EXEC_TIMEOUT');
  const f = fakeAdapter({ exitCode: 1, stderr: 'Not logged in. PRIVATE_AUTH_SENTINEL' }); clean(t, f.tempRoot);
  await assert.rejects(f.adapter.reviewMission(PAYLOAD), e => {
    assert.equal(e.code, 'CODEX_AUTH_BLOCKED');
    assert.equal(e.message.includes('PRIVATE_AUTH_SENTINEL'), false);
    return true;
  });
});

test('rejects output referring to an unlisted changed file or malformed JSON schema', async t => {
  const f = fakeAdapter({ output: report({ findings: [{ code: 'outside_diff', severity: 'high', file: 'package.json', evidenceRef: BASE + '/pull/45' }] }) }); clean(t, f.tempRoot);
  await assert.rejects(f.adapter.reviewMission(PAYLOAD), e => e.code === 'CODEX_OUTPUT_INVALID');
  const bad = fakeAdapter({ output: { outcome: 'PASS', summary: 'ok', findings: [], extra: true } }); clean(t, bad.tempRoot);
  await assert.rejects(bad.adapter.reviewMission(PAYLOAD), e => e.code === 'CODEX_OUTPUT_INVALID');
});

test('rejects concurrent review attempts', async t => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dual-ai-codex-lock-test-'));
  const adapter = createCodexWslReviewAdapter({
    loadReviewBundle: async () => { await gate; return bundle(); },
    distribution: 'Ubuntu',
    codexPath: '/home/testuser/.local/bin/codex',
    wslExe: 'C:\\Windows\\System32\\wsl.exe',
    tempRoot,
    execFileSyncImpl: () => { throw new Error('no WSL process in this unit test'); },
  });
  clean(t, tempRoot);
  const first = adapter.reviewMission(PAYLOAD);
  await new Promise(resolve => setImmediate(resolve));
  await assert.rejects(adapter.reviewMission(PAYLOAD), e => e.code === 'REVIEW_BLOCKED');
  release();
  await assert.rejects(first, e => e.code === 'WSL_UNAVAILABLE');
});

test('rejects invalid WSL distribution and Codex executable path during bootstrap', () => {
  assert.throws(() => validateWslConfig({ distribution: '../bad', codexPath: '/usr/bin/codex', wslExe: 'C:\\Windows\\System32\\wsl.exe' }), e => e.code === 'CODEX_CONFIG_INVALID');
  assert.throws(() => validateWslConfig({ distribution: 'Ubuntu', codexPath: '/home/user/../codex', wslExe: 'C:\\Windows\\System32\\wsl.exe' }), e => e.code === 'CODEX_CONFIG_INVALID');
});
