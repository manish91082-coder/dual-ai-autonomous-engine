'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const {
  CREDENTIAL_TARGET, WindowsCredentialStoreError, createWindowsCredentialStore, encodePowerShell,
} = require('../windows-credential-store.cjs');

function keyPem() {
  return crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' });
}
function fakeSpawn(resultFactory) {
  const calls = [];
  return {
    calls,
    spawn: (file, args, options) => {
      calls.push({ file, args, options });
      return resultFactory(file, args, options);
    },
  };
}
test('rejects non-Windows platforms without launching any process', () => {
  const fake = fakeSpawn(() => { throw new Error('must not execute'); });
  assert.throws(() => createWindowsCredentialStore({ platform: 'linux', spawnSyncImpl: fake.spawn }),
    error => error instanceof WindowsCredentialStoreError && error.code === 'WINDOWS_CREDENTIAL_STORE_UNAVAILABLE');
  assert.equal(fake.calls.length, 0);
});
test('only production credential target or isolated CI namespace is allowed', () => {
  assert.throws(() => createWindowsCredentialStore({ platform: 'win32', target: 'OtherApp/Secret' }),
    error => error.code === 'CREDENTIAL_TARGET_NOT_ALLOWED');
  assert.throws(() => createWindowsCredentialStore({ platform: 'win32', target: "DualAIStudio/CI/x');exit 0;('" }),
    error => error.code === 'CREDENTIAL_TARGET_NOT_ALLOWED');
  assert.doesNotThrow(() => createWindowsCredentialStore({ platform: 'win32', target: CREDENTIAL_TARGET, spawnSyncImpl: () => ({ status: 0, stdout: '', stderr: '' }) }));
});
test('default Windows Credential Manager operation timeout allows cold PowerShell initialization', () => {
  let capturedTimeout;
  const store = createWindowsCredentialStore({
    platform: 'win32',
    spawnSyncImpl: (_file, _args, options) => { capturedTimeout = options.timeout; return { status: 0, stdout: 'OK', stderr: '' }; },
  });
  assert.deepEqual(store.deletePrivateKey(), { deleted: true, target: CREDENTIAL_TARGET });
  assert.equal(capturedTimeout, 20000);
});

test('PowerShell commands use EncodedCommand and never place the private key in command arguments', () => {
  const pem = keyPem();
  let captured;
  const fake = fakeSpawn((_file, args, options) => { captured = { args, options }; return { status: 0, stdout: 'OK', stderr: '' }; });
  const store = createWindowsCredentialStore({ platform: 'win32', spawnSyncImpl: fake.spawn });
  store.storePrivateKey(pem);
  assert.ok(captured.args.includes('-EncodedCommand'));
  assert.equal(captured.args.some(arg => arg.includes(pem)), false);
  assert.equal(captured.options.input, Buffer.from(pem, 'utf8').toString('base64'));
  assert.equal(JSON.stringify(captured.args).includes(pem), false);
});
test('private key is validated as RSA before any OS write call', () => {
  let calls = 0;
  const fake = fakeSpawn(() => { calls += 1; return { status: 0, stdout: 'OK', stderr: '' }; });
  const store = createWindowsCredentialStore({ platform: 'win32', spawnSyncImpl: fake.spawn });
  assert.throws(() => store.storePrivateKey('not-a-private-key'), error => error.code === 'GITHUB_APP_PRIVATE_KEY_INVALID');
  assert.equal(calls, 0);
});
test('read parses a base64 PEM from the credential store without logging it', () => {
  const pem = keyPem();
  const encoded = Buffer.from(pem, 'utf8').toString('base64');
  let captured;
  const fake = fakeSpawn((_file, args, options) => { captured = { args, options }; return { status: 0, stdout: encoded, stderr: '' }; });
  const store = createWindowsCredentialStore({ platform: 'win32', spawnSyncImpl: fake.spawn });
  assert.equal(store.readPrivateKey(), pem);
  assert.equal(JSON.stringify(captured.args).includes(pem), false);
  assert.equal(captured.options.input, undefined);
});
test('read fails with a redacted error when credential is missing or corrupted', () => {
  const missing = createWindowsCredentialStore({ platform: 'win32', spawnSyncImpl: () => ({ status: 30, stdout: '', stderr: 'CREDENTIAL_NOT_FOUND' }) });
  assert.throws(() => missing.readPrivateKey(), error => error.code === 'GITHUB_APP_PRIVATE_KEY_UNAVAILABLE');
  const malformed = createWindowsCredentialStore({ platform: 'win32', spawnSyncImpl: () => ({ status: 0, stdout: 'not-base64!', stderr: '' }) });
  assert.throws(() => malformed.readPrivateKey(), error => error.code === 'GITHUB_APP_PRIVATE_KEY_UNAVAILABLE');
});
test('timeout and spawn failures are converted to safe status codes', () => {
  const timeoutStore = createWindowsCredentialStore({ platform: 'win32', spawnSyncImpl: () => ({ status: null, error: { code: 'ETIMEDOUT', message: 'secret detail' } }) });
  assert.throws(() => timeoutStore.readPrivateKey(), error => error.code === 'WINDOWS_CREDENTIAL_STORE_TIMEOUT');
  const failedStore = createWindowsCredentialStore({ platform: 'win32', spawnSyncImpl: () => { throw new Error('secret detail'); } });
  assert.throws(() => failedStore.readPrivateKey(), error => error.code === 'WINDOWS_CREDENTIAL_STORE_PROCESS_FAILED');
});
test('script encoder emits UTF-16LE base64 for PowerShell EncodedCommand', () => {
  const script = "$ErrorActionPreference = 'Stop'";
  assert.equal(Buffer.from(encodePowerShell(script), 'base64').toString('utf16le'), script);
});
test('store and delete expose metadata only and never echo credential material', () => {
  const pem = keyPem();
  const fake = fakeSpawn((_file, _args, options) => ({ status: 0, stdout: 'OK', stderr: '' }));
  const store = createWindowsCredentialStore({ platform: 'win32', spawnSyncImpl: fake.spawn, target: 'DualAIStudio/CI/TestKey' });
  assert.deepEqual(store.storePrivateKey(pem), { stored: true, target: 'DualAIStudio/CI/TestKey' });
  assert.deepEqual(store.deletePrivateKey(), { deleted: true, target: 'DualAIStudio/CI/TestKey' });
  assert.equal(JSON.stringify(fake.calls.map(call => call.args)).includes(pem), false);
});
test('Windows Credential Manager API declarations use generic credentials and current-user persistence', () => {
  const fake = fakeSpawn((_file, args) => ({ status: 0, stdout: 'OK', stderr: '' }));
  const store = createWindowsCredentialStore({ platform: 'win32', spawnSyncImpl: fake.spawn });
  store.deletePrivateKey();
  const encoded = fake.calls[0].args[fake.calls[0].args.indexOf('-EncodedCommand') + 1];
  const script = Buffer.from(encoded, 'base64').toString('utf16le');
  assert.match(script, /CredReadW/);
  assert.match(script, /CredWriteW/);
  assert.match(script, /CredDeleteW/);
  assert.match(script, /CredReadW\(target, 1, 0/);
  assert.match(script, /Persist = 2/);
});
test('real Windows Credential Manager integration round-trips an ephemeral RSA key on Windows runners', { skip: process.platform !== 'win32' }, async () => {
  const store = createWindowsCredentialStore({ target: 'DualAIStudio/CI/GitHubAppPrivateKey' });
  const pem = keyPem();
  try {
    store.deletePrivateKey();
    assert.equal(store.storePrivateKey(pem).stored, true);
    assert.equal(store.readPrivateKey(), pem);
  } finally {
    store.deletePrivateKey();
  }
});
