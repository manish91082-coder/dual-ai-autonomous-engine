'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const sourceRoot = process.env.DUAL_AI_EXTENSION_SOURCE;
assert.ok(sourceRoot, 'DUAL_AI_EXTENSION_SOURCE is required');
const backgroundPath = path.join(sourceRoot, 'background.js');
const manifestPath = path.join(sourceRoot, 'manifest.json');
assert.ok(fs.existsSync(backgroundPath), 'Materialized v2.3.0 background.js is required');
assert.ok(fs.existsSync(manifestPath), 'Materialized v2.3.0 manifest.json is required');

function event() {
  const listeners = [];
  return {
    addListener(fn) { listeners.push(fn); },
    removeListener(fn) {
      const index = listeners.indexOf(fn);
      if (index >= 0) listeners.splice(index, 1);
    },
    async emit(...args) {
      const results = [];
      for (const fn of listeners) results.push(await fn(...args));
      return results;
    },
    listeners,
  };
}

function storageArea(initial = {}) {
  const values = { ...initial };
  const calls = [];
  return {
    values,
    calls,
    async get(keys) {
      const names = Array.isArray(keys) ? keys : (typeof keys === 'string' ? [keys] : Object.keys(keys || {}));
      return Object.fromEntries(names.filter(name => Object.hasOwn(values, name)).map(name => [name, values[name]]));
    },
    async set(patch) {
      calls.push({ op: 'set', keys: Object.keys(patch) });
      Object.assign(values, patch);
    },
    async remove(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      calls.push({ op: 'remove', keys: list.slice() });
      for (const key of list) delete values[key];
    },
    async setAccessLevel(value) { calls.push({ op: 'setAccessLevel', value }); },
  };
}

function buildHarness({ local = {}, session = {}, fetchResponse = { private: true, default_branch: 'main' } } = {}) {
  const localStore = storageArea(local);
  const sessionStore = storageArea(session);
  const listeners = {
    installed: event(), startup: event(), message: event(), connect: event(),
    alarm: event(), actionClick: event(), tabUpdated: event(),
  };
  const alarmCalls = [];
  const requests = [];
  const chrome = {
    runtime: {
      id: 'bblogjmaoligcidaldejplhjnodplnmm',
      onInstalled: listeners.installed,
      onStartup: listeners.startup,
      onMessage: listeners.message,
      onConnect: listeners.connect,
      getURL: value => `chrome-extension://test/${value}`,
      getManifest: () => ({ version: '2.3.0' }),
      async getPlatformInfo() { return { os: 'win' }; },
    },
    storage: { local: localStore, session: sessionStore },
    alarms: {
      onAlarm: listeners.alarm,
      async clear(name) { alarmCalls.push({ op: 'clear', name }); },
      create(name, options) { alarmCalls.push({ op: 'create', name, options }); },
    },
    action: { onClicked: listeners.actionClick },
    tabs: {
      onUpdated: listeners.tabUpdated,
      async query() { return []; },
      async get() { throw new Error('unused tabs.get'); },
      async create() { throw new Error('unused tabs.create'); },
      async sendMessage() { throw new Error('unused tabs.sendMessage'); },
    },
    scripting: { async executeScript() { throw new Error('unused scripting.executeScript'); } },
  };

  const streamUtils = {
    async fetchWithTimeout(fetchFn, url, options) {
      requests.push({ url, options });
      const response = await fetchFn(url, options);
      const text = await response.text();
      return { response, text };
    },
    sanitizeGitHubError: value => String(value || 'GitHub request failed'),
    summarizeMissionStatusComments: () => ({ latestStatus: null, comments: [] }),
    createPortStreamSession: () => { throw new Error('unused stream'); },
  };
  const controlChannel = { COMMAND_MARKER: '<!-- DUAL-AI-CONTROL:COMMAND v1 -->' };
  const context = {
    chrome,
    console,
    AbortController,
    TextDecoder,
    setTimeout,
    clearTimeout,
    Date,
    URL,
    fetch: async (url, options) => ({
      ok: true,
      status: 200,
      statusText: 'OK',
      async text() { return JSON.stringify(fetchResponse); },
      url,
      options,
    }),
    importScripts(...names) {
      assert.deepEqual(names, ['stream-utils.js', 'control-channel.js']);
      context.DualAIStreamUtils = streamUtils;
      context.DualAIControlChannel = controlChannel;
    },
  };
  context.DualAIStreamUtils = streamUtils;
  context.DualAIControlChannel = controlChannel;
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(backgroundPath, 'utf8'), context, {
    filename: 'background.js', timeout: 3000,
  });

  async function sendMessage(message) {
    let response;
    let responseCount = 0;
    const listener = listeners.message.listeners[0];
    assert.equal(typeof listener, 'function', 'runtime message listener must register');
    const returned = listener(message, {}, value => {
      response = value;
      responseCount += 1;
    });
    assert.equal(returned, true, 'background listener keeps the response channel open');
    for (let attempt = 0; attempt < 50 && responseCount === 0; attempt += 1) {
      await new Promise(resolve => setImmediate(resolve));
    }
    assert.equal(responseCount, 1, 'background must respond exactly once');
    return response;
  }

  return { localStore, sessionStore, listeners, requests, sendMessage };
}

test('v2.3.0 baseline is explicitly not yet the goal-once Native Messaging release', () => {
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  assert.equal(manifest.version, '2.3.0');
  assert.equal(manifest.manifest_version, 3);
  assert.ok(Array.isArray(manifest.permissions));
  assert.equal(manifest.permissions.includes('nativeMessaging'), false,
    'v2.3.0 must remain identified as the legacy release until the reviewed v2.4.0 migration');
});

test('existing GitHub PAT survives extension update while transient NVIDIA session keys are cleared', async () => {
  const pat = 'PAT_SENTINEL_DO_NOT_LOG';
  const harness = buildHarness({
    local: { githubRepository: 'manish91082-coder/dual-ai-autonomous-engine', githubToken: pat },
    session: { nvidiaApiKey: 'NVIDIA_SENTINEL_DO_NOT_LOG', nvidiaModelKeys: { 'nvidia/test': 'MODEL_KEY_SENTINEL' } },
  });

  await harness.listeners.installed.emit({ reason: 'update' });

  assert.equal(harness.localStore.values.githubToken, pat,
    'GitHub token remains in local profile data across the extension update handler');
  assert.equal(harness.localStore.values.githubRepository, 'manish91082-coder/dual-ai-autonomous-engine');
  assert.equal(Object.hasOwn(harness.sessionStore.values, 'nvidiaApiKey'), false,
    'the legacy direct-NVIDIA key is explicitly removed on extension update');
  assert.equal(Object.hasOwn(harness.sessionStore.values, 'nvidiaModelKeys'), false,
    'legacy model-specific NVIDIA session keys are explicitly removed on update');

  const localRemovals = harness.localStore.calls.filter(call => call.op === 'remove');
  assert.deepEqual(localRemovals, [], 'the update handler must not remove the saved GitHub PAT');
  const accessLevels = [
    ...harness.localStore.calls.filter(call => call.op === 'setAccessLevel'),
    ...harness.sessionStore.calls.filter(call => call.op === 'setAccessLevel'),
  ];
  assert.equal(accessLevels.length, 2, 'both storage areas must be restricted to trusted extension contexts');
  assert.ok(accessLevels.every(call => call.value?.accessLevel === 'TRUSTED_CONTEXTS'));
});

test('SAVE_GITHUB_CONFIG reuses the existing local PAT when the token field is blank', async () => {
  const pat = 'PAT_SENTINEL_REUSED_FROM_PROFILE';
  const harness = buildHarness({
    local: { githubRepository: 'manish91082-coder/dual-ai-autonomous-engine', githubToken: pat },
    fetchResponse: { private: true, default_branch: 'main' },
  });

  const response = await harness.sendMessage({
    type: 'SAVE_GITHUB_CONFIG',
    repository: 'manish91082-coder/dual-ai-autonomous-engine',
    token: '',
    publicConsent: true,
  });

  assert.equal(response.ok, true, 'a blank token field should reuse the saved credential');
  assert.equal(harness.localStore.values.githubToken, pat);
  assert.equal(harness.requests.length, 1, 'repository verification uses the stored token exactly once');
  assert.equal(harness.requests[0].url,
    'https://api.github.com/repos/manish91082-coder/dual-ai-autonomous-engine');
  assert.equal(harness.requests[0].options.headers.Authorization, `Bearer ${pat}`);
  assert.equal(JSON.stringify(response).includes(pat), false,
    'the response must not echo the stored PAT');
});

test('Chrome startup does not clear the durable GitHub PAT or prompt for it', async () => {
  const pat = 'PAT_SENTINEL_SURVIVES_STARTUP';
  const harness = buildHarness({
    local: { githubRepository: 'manish91082-coder/dual-ai-autonomous-engine', githubToken: pat },
  });

  await harness.listeners.startup.emit();
  await new Promise(resolve => setImmediate(resolve));

  assert.equal(harness.localStore.values.githubToken, pat);
  assert.equal(harness.localStore.values.githubRepository, 'manish91082-coder/dual-ai-autonomous-engine');
  assert.equal(harness.localStore.calls.some(call => call.op === 'remove'), false);
});
