'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createCodexWslAuthProbe } = require('../codex-auth-probe.cjs');

const CONFIG = {
  distribution: 'Ubuntu',
  codexPath: '/home/manu/.local/bin/codex',
  wslExe: 'C:\\Windows\\System32\\wsl.exe',
};

test('reports readiness only for an authenticated ChatGPT account', async () => {
  let captured;
  const probe = createCodexWslAuthProbe({
    ...CONFIG,
    spawnSyncImpl: (exe, args, options) => {
      captured = { exe, args, options };
      return { status: 0, stdout: 'Logged in using ChatGPT\\n', stderr: '' };
    },
  });
  assert.equal(await probe(), true);
  assert.equal(captured.exe, CONFIG.wslExe);
  assert.deepEqual(captured.args, ['-d', 'Ubuntu', '--exec', CONFIG.codexPath, 'login', 'status']);
  assert.equal(captured.options.windowsHide, true);
  assert.equal(captured.options.stdio[0], 'ignore');
});

test('rejects an API-key Codex session even when the CLI reports authenticated', async () => {
  const probe = createCodexWslAuthProbe({
    ...CONFIG,
    spawnSyncImpl: () => ({ status: 0, stdout: 'Logged in using API key\\n' }),
  });
  assert.equal(await probe(), false);
});

test('rejects signed-out, timeout, command failure and excessive output', async t => {
  const cases = [
    { result: { status: 1, stdout: 'Not logged in' } },
    { result: { status: 0, stdout: 'Logged in using another method' } },
    { result: { status: 0, stdout: 'Logged in using ChatGPT', error: new Error('timeout') } },
    { result: { status: 0, stdout: 'ChatGPT'.repeat(2000) } },
  ];
  for (const item of cases) {
    await t.test('not ready', async () => {
      const probe = createCodexWslAuthProbe({ ...CONFIG, spawnSyncImpl: () => item.result });
      assert.equal(await probe(), false);
    });
  }
});

test('rejects unsafe WSL distribution and Codex path configuration', () => {
  assert.throws(() => createCodexWslAuthProbe({ ...CONFIG, distribution: '../other' }), /CODEX_AUTH_PROBE_CONFIG_INVALID/);
  assert.throws(() => createCodexWslAuthProbe({ ...CONFIG, codexPath: '/home/user/../evil' }), /CODEX_AUTH_PROBE_CONFIG_INVALID/);
});
