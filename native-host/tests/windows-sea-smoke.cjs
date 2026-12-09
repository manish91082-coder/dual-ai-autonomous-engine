'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { randomUUID } = require('node:crypto');
const { encodeFrame, decodeFrame } = require('../native-messaging-protocol.cjs');
const { EXPECTED_EXTENSION_ORIGIN } = require('../host-launch-policy.cjs');

const executable = process.argv[2];
if (!executable) throw new Error('EXE_PATH_REQUIRED');

function waitForClose(child, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      child.kill();
      reject(new Error('NATIVE_HOST_EXIT_TIMEOUT'));
    }, timeoutMs);
    timer.unref?.();
    const onClose = (...args) => {
      cleanup();
      resolve(args);
    };
    const cleanup = () => {
      clearTimeout(timer);
      child.removeListener('close', onClose);
    };
    child.once('close', onClose);
  });
}

function decodeSingleFrame(stdout) {
  assert.ok(stdout.length >= 4, 'host emitted a complete frame header');
  const length = stdout.readUInt32LE(0);
  assert.ok(length >= 2 && length <= 128 * 1024, 'response frame length is bounded');
  assert.equal(stdout.length, length + 4, 'stdout contains exactly one frame and no diagnostic bytes');
  return decodeFrame(stdout);
}

async function launchAllowedOrigin() {
  const child = spawn(executable, [
    EXPECTED_EXTENSION_ORIGIN,
    '--parent-window=0',
  ], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });

  const stdoutChunks = [];
  const stderrChunks = [];
  child.stdout.on('data', chunk => stdoutChunks.push(Buffer.from(chunk)));
  child.stderr.on('data', chunk => stderrChunks.push(Buffer.from(chunk)));
  const closePromise = waitForClose(child);
  child.stdin.write(encodeFrame({
    protocolVersion: 1,
    requestId: randomUUID(),
    issuedAtMs: Date.now(),
    action: 'health',
    payload: {},
  }));
  child.stdin.end();

  const [code] = await closePromise;
  assert.equal(code, 0);
  const stdout = Buffer.concat(stdoutChunks);
  const response = decodeSingleFrame(stdout);
  assert.equal(response.ok, true);
  assert.equal(response.result.githubAuthReady, false);
  assert.equal(response.result.codexAuthReady, false);
  assert.equal(Buffer.concat(stderrChunks).length, 0, 'successful host has no stderr diagnostics');
}

async function launchWrongOrigin() {
  const child = spawn(executable, ['chrome-extension://wrong-extension/'], {
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const stdoutChunks = [];
  const stderrChunks = [];
  child.stdout.on('data', chunk => stdoutChunks.push(Buffer.from(chunk)));
  child.stderr.on('data', chunk => stderrChunks.push(Buffer.from(chunk)));
  const closePromise = waitForClose(child);
  child.stdin.end();

  const [code] = await closePromise;
  assert.notEqual(code, 0);
  assert.equal(Buffer.concat(stdoutChunks).length, 0, 'unauthorized host writes no protocol stdout');
  assert.match(Buffer.concat(stderrChunks).toString('utf8'), /^NATIVE_HOST_ORIGIN_REJECTED\r?\n?$/);
}

(async () => {
  await launchAllowedOrigin();
  await launchWrongOrigin();
  process.stdout.write('WINDOWS_SEA_NATIVE_MESSAGING_SMOKE_PASS\n');
})().catch(() => {
  process.stderr.write('WINDOWS_SEA_NATIVE_MESSAGING_SMOKE_FAILED\n');
  process.exitCode = 1;
});
