'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { randomUUID } = require('node:crypto');
const { encodeFrame, decodeFrame } = require('../native-messaging-protocol.cjs');
const { EXPECTED_EXTENSION_ORIGIN } = require('../host-launch-policy.cjs');

const executable = process.argv[2];
if (!executable) throw new Error('EXE_PATH_REQUIRED');

function readFirstFrame(child, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    let buffer = Buffer.alloc(0);
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('NATIVE_HOST_RESPONSE_TIMEOUT'));
    }, timeoutMs);

    const cleanup = () => {
      clearTimeout(timer);
      child.stdout.removeListener('data', onData);
      child.stdout.removeListener('error', onError);
      child.removeListener('close', onClose);
    };
    const onError = () => { cleanup(); reject(new Error('NATIVE_HOST_STDOUT_ERROR')); };
    const onClose = code => {
      cleanup();
      reject(new Error('NATIVE_HOST_CLOSED_BEFORE_RESPONSE_' + code));
    };
    const onData = chunk => {
      buffer = buffer.length ? Buffer.concat([buffer, chunk]) : Buffer.from(chunk);
      if (buffer.length < 4) return;
      const length = buffer.readUInt32LE(0);
      if (length < 2 || length > 128 * 1024) {
        cleanup();
        reject(new Error('NATIVE_HOST_BAD_RESPONSE_LENGTH'));
        return;
      }
      if (buffer.length < length + 4) return;
      const frame = buffer.subarray(0, length + 4);
      const extra = buffer.subarray(length + 4);
      if (extra.length !== 0) {
        cleanup();
        reject(new Error('NATIVE_HOST_EXTRA_STDOUT_BYTES'));
        return;
      }
      cleanup();
      try { resolve(decodeFrame(frame)); }
      catch { reject(new Error('NATIVE_HOST_BAD_RESPONSE_FRAME')); }
    };

    child.stdout.on('data', onData);
    child.stdout.once('error', onError);
    child.once('close', onClose);
  });
}

async function launchAllowedOrigin() {
  const child = spawn(executable, [
    EXPECTED_EXTENSION_ORIGIN,
    '--parent-window=0',
  ], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });

  const responsePromise = readFirstFrame(child);
  child.stdin.write(encodeFrame({
    protocolVersion: 1,
    requestId: randomUUID(),
    issuedAtMs: Date.now(),
    action: 'health',
    payload: {},
  }));
  const response = await responsePromise;
  assert.equal(response.ok, true);
  assert.equal(response.result.githubAuthReady, false);
  assert.equal(response.result.codexAuthReady, false);
  child.stdin.end();
  const [code] = await once(child, 'close');
  assert.equal(code, 0);
}

async function launchWrongOrigin() {
  const child = spawn(executable, ['chrome-extension://wrong-extension/'], {
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const stdout = [];
  const stderr = [];
  child.stdout.on('data', chunk => stdout.push(Buffer.from(chunk)));
  child.stderr.on('data', chunk => stderr.push(Buffer.from(chunk)));
  child.stdin.end();
  const [code] = await once(child, 'close');
  assert.notEqual(code, 0);
  assert.equal(Buffer.concat(stdout).length, 0);
  assert.match(Buffer.concat(stderr).toString('utf8'), /NATIVE_HOST_ORIGIN_REJECTED/);
}

(async () => {
  await launchAllowedOrigin();
  await launchWrongOrigin();
  process.stdout.write('WINDOWS_SEA_NATIVE_MESSAGING_SMOKE_PASS\n');
})().catch(() => {
  process.stderr.write('WINDOWS_SEA_NATIVE_MESSAGING_SMOKE_FAILED\n');
  process.exitCode = 1;
});
