import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ext = path.dirname(fileURLToPath(import.meta.url));
const src = path.resolve(process.argv[2] || process.env.DUAL_AI_EXTENSION_SOURCE || path.join(ext, 'v2.3.0-working'));
const fail = message => { throw new Error(message); };
if (!fs.existsSync(src)) fail('Run extension/materialize-v2.3.0.mjs first.');
const manifest = JSON.parse(fs.readFileSync(path.join(src, 'manifest.json'), 'utf8'));
if (manifest.manifest_version !== 3 || manifest.version !== '2.3.0' ||
    manifest.background?.service_worker !== 'background.js') fail('Manifest/version/service worker mismatch.');
if (manifest.key || manifest.update_url) fail('Unexpected package key/update_url changed the unpacked identity/update model.');
const expectedPermissions = ['alarms', 'scripting', 'storage', 'tabs', 'unlimitedStorage'];
const same = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
if (!same(manifest.permissions || [], expectedPermissions)) fail('Manifest permission allowlist mismatch.');
const expectedHosts = [
  'https://api.github.com/*', 'https://chat.openai.com/*',
  'https://chatgpt.com/*', 'https://integrate.api.nvidia.com/*'
];
if (!same(manifest.host_permissions || [], expectedHosts)) fail('Manifest host allowlist mismatch.');
console.log('PASS MV3 v2.3.0, unpacked/no-auto-update identity fields, permissions and host allowlists');

for (const file of ['background.js', 'workspace.js', 'chatgpt-bridge.js', 'stream-utils.js', 'control-channel.js']) {
  if (!fs.existsSync(path.join(src, file))) fail('Missing source file ' + file);
  const result = spawnSync(process.execPath, ['--check', file], { cwd: src, encoding: 'utf8' });
  if (result.status !== 0) fail(`JavaScript syntax failed for ${file}: ${result.stderr}`);
}
console.log('PASS JavaScript syntax 5/5');

const html = fs.readFileSync(path.join(src, 'workspace.html'), 'utf8');
const refs = [...html.matchAll(/<(?:script|link)\b[^>]*(?:src|href)=['"]([^'"]+)['"]/gi)].map(match => match[1]);
for (const ref of refs) {
  if (/^(?:https?:)?\/\//i.test(ref) || /^data:/i.test(ref) || !fs.existsSync(path.join(src, ref))) {
    fail('Unsafe or missing workspace asset ' + ref);
  }
}
for (const imported of ['stream-utils.js', 'control-channel.js']) {
  if (!fs.existsSync(path.join(src, imported))) fail('Missing service-worker import ' + imported);
}
console.log(`PASS workspace references (${refs.length}) and service-worker imports`);

const credentialPatterns = [
  /nvapi-[A-Za-z0-9_-]{20,}/,
  /github_pat_[A-Za-z0-9_]{20,}/,
  /ghp_[A-Za-z0-9]{20,}/,
  /sk-(?:proj-)?[A-Za-z0-9_-]{24,}/,
  /Bearer\s+[A-Za-z0-9._~+/-]{20,}/i
];
const scanFiles = ['background.js', 'workspace.js', 'chatgpt-bridge.js', 'stream-utils.js',
  'control-channel.js', 'tests/background-stream.test.cjs',
  'tests/extension-runtime.test.cjs', 'tests/control-channel.test.cjs'];
for (const file of scanFiles) {
  const body = fs.readFileSync(path.join(src, file), 'utf8');
  if (credentialPatterns.some(pattern => pattern.test(body))) fail('Possible credential pattern in ' + file);
}
const bridgeContractPath = path.join(ext, 'tests', 'chatgpt-bridge-contract.test.cjs');
if (!fs.existsSync(bridgeContractPath)) fail('Missing source-based ChatGPT bridge contract test.');
const bridgeContractSource = fs.readFileSync(bridgeContractPath, 'utf8');
if (credentialPatterns.some(pattern => pattern.test(bridgeContractSource))) {
  fail('Possible credential pattern in ChatGPT bridge contract test.');
}
console.log('PASS runtime and bridge-test credential-pattern scan');

const test = spawnSync(process.execPath, [
  '--test',
  'tests/background-stream.test.cjs',
  'tests/extension-runtime.test.cjs',
  'tests/control-channel.test.cjs'
], { cwd: src, encoding: 'utf8' });
process.stdout.write(test.stdout || '');
if (test.status !== 0) fail('Regression tests failed: ' + test.stderr);
const bridgeContractTest = spawnSync(process.execPath, ['--test', bridgeContractPath], {
  cwd: ext,
  encoding: 'utf8',
  env: { ...process.env, DUAL_AI_EXTENSION_SOURCE: src }
});
process.stdout.write(bridgeContractTest.stdout || '');
if (bridgeContractTest.status !== 0) {
  fail('ChatGPT bridge contract tests failed: ' + bridgeContractTest.stderr);
}
console.log('PASS source-based ChatGPT bridge CHECK_STATUS contract tests');

const credentialLifecycleTestPath = path.join(ext, 'tests', 'credential-lifecycle-baseline.test.cjs');
if (!fs.existsSync(credentialLifecycleTestPath)) fail('Missing v2.3.0 credential lifecycle baseline tests.');
const credentialLifecycleSource = fs.readFileSync(credentialLifecycleTestPath, 'utf8');
if (credentialPatterns.some(pattern => pattern.test(credentialLifecycleSource))) {
  fail('Possible credential pattern in v2.3.0 credential lifecycle baseline test.');
}
const credentialLifecycleTest = spawnSync(process.execPath, ['--test', credentialLifecycleTestPath], {
  cwd: ext,
  encoding: 'utf8',
  env: { ...process.env, DUAL_AI_EXTENSION_SOURCE: src }
});
process.stdout.write(credentialLifecycleTest.stdout || '');
if (credentialLifecycleTest.status !== 0) {
  fail('Credential lifecycle baseline tests failed: ' + credentialLifecycleTest.stderr);
}
console.log('PASS v2.3.0 credential lifecycle baseline tests');

console.log('Dual AI Studio v2.3.0 validation: PASS');
console.log('Offline validation only. Live Chrome and GitHub heartbeat remain opt-in and untested here.');
