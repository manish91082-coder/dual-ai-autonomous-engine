'use strict';

const path = require('node:path');
const { createGitHubAppTokenProvider } = require('./github-app-token-provider.cjs');
const { createWindowsCredentialStore } = require('./windows-credential-store.cjs');
const { createGitHubReviewBundleLoader } = require('./github-review-bundle-loader.cjs');
const { createCodexWslReviewAdapter } = require('./codex-wsl-review-adapter.cjs');
const { createGitHubReviewCommentPublisher } = require('./github-review-comment-publisher.cjs');
const { createNativeMessagingHost } = require('./native-messaging-host.cjs');
const { createCodexWslAuthProbe } = require('./codex-auth-probe.cjs');

const HOST_VERSION = '0.2.0';
const REPOSITORY = Object.freeze({ owner: 'manish91082-coder', name: 'dual-ai-autonomous-engine' });

class GoalOnceRuntimeError extends Error {
  constructor(code) { super(code); this.name = 'GoalOnceRuntimeError'; this.code = code; }
}
function fail(code) { throw new GoalOnceRuntimeError(code); }

function validateRuntimeConfig(config) {
  const keys = [
    'schemaVersion', 'appId', 'installationId', 'repositoryId',
    'owner', 'repository', 'appBotLogin', 'wslDistribution', 'codexPath',
  ];
  if (!config || typeof config !== 'object' || Array.isArray(config)) fail('RUNTIME_CONFIG_INVALID');
  const actual = Object.keys(config).sort();
  const expected = keys.slice().sort();
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) {
    fail('RUNTIME_CONFIG_INVALID');
  }
  if (config.schemaVersion !== 1 ||
      String(config.appId).length < 1 || String(config.appId).length > 24 ||
      !/^[0-9]+$/.test(String(config.appId)) ||
      !Number.isSafeInteger(Number(config.installationId)) || Number(config.installationId) < 1 ||
      !Number.isSafeInteger(Number(config.repositoryId)) || Number(config.repositoryId) < 1 ||
      config.owner !== REPOSITORY.owner || config.repository !== REPOSITORY.name ||
      typeof config.appBotLogin !== 'string' || !/^[a-z0-9][a-z0-9-]{0,38}\[bot\]$/.test(config.appBotLogin) ||
      typeof config.wslDistribution !== 'string' || !/^[A-Za-z0-9._-]{1,64}$/.test(config.wslDistribution) ||
      typeof config.codexPath !== 'string' || !/^\/[A-Za-z0-9._/-]{1,180}$/.test(config.codexPath) ||
      config.codexPath.split('/').some(item => item === '..')) fail('RUNTIME_CONFIG_INVALID');
  return Object.freeze({
    schemaVersion: 1,
    appId: String(config.appId),
    installationId: Number(config.installationId),
    repositoryId: Number(config.repositoryId),
    owner: config.owner,
    repository: config.repository,
    appBotLogin: config.appBotLogin,
    wslDistribution: config.wslDistribution,
    codexPath: config.codexPath,
  });
}

function createGoalOnceRuntime(options = {}) {
  const config = validateRuntimeConfig(options.config);
  const credentialStore = options.credentialStore || createWindowsCredentialStore();
  if (!credentialStore || typeof credentialStore.readPrivateKey !== 'function') fail('CREDENTIALS_BLOCKED');
  const fetchImpl = options.fetchImpl || globalThis.fetch;

  const tokenProvider = options.tokenProvider || createGitHubAppTokenProvider({
    appId: config.appId,
    installationId: config.installationId,
    repositoryId: config.repositoryId,
    owner: config.owner,
    repository: config.repository,
    readPrivateKey: () => credentialStore.readPrivateKey(),
    fetchImpl,
    now: options.now,
  });
  const bundleLoader = options.bundleLoader || createGitHubReviewBundleLoader({
    fetchImpl: options.publicFetchImpl || fetchImpl,
    requestTimeoutMs: options.requestTimeoutMs,
  });
  const codexAdapter = options.codexAdapter || createCodexWslReviewAdapter({
    loadReviewBundle: bundleLoader.loadReviewBundle,
    distribution: config.wslDistribution,
    codexPath: config.codexPath,
    wslExe: options.wslExe,
    timeoutMs: options.codexTimeoutMs,
    pathTimeoutMs: options.pathTimeoutMs,
    spawnImpl: options.spawnImpl,
    execFileSyncImpl: options.execFileSyncImpl,
    fsImpl: options.fsImpl,
    tempRoot: options.tempRoot,
    env: options.env,
    now: options.now,
  });
  const codexAuthProbe = options.codexAuthProbe || createCodexWslAuthProbe({
    distribution: config.wslDistribution,
    codexPath: config.codexPath,
    wslExe: options.wslExe,
    spawnSyncImpl: options.spawnSyncImpl,
  });
  const publisher = options.publisher || createGitHubReviewCommentPublisher({
    tokenProvider,
    appBotLogin: config.appBotLogin,
    fetchImpl,
    requestTimeoutMs: options.requestTimeoutMs,
  });

  async function reviewMission(payload) {
    // Preflight the OS-protected GitHub App key before invoking Codex; missing
    // credentials must never consume a ChatGPT-plan review allowance.
    try { await tokenProvider.getInstallationToken(); }
    catch { fail('CREDENTIALS_BLOCKED'); }
    let codexReady = false;
    try { codexReady = (await codexAuthProbe()) === true; } catch {}
    if (!codexReady) fail('CODEX_AUTH_BLOCKED');
    let report;
    try {
      report = await codexAdapter.reviewMission(payload);
    } catch (error) {
      const code = String(error?.code || '');
      if (code === 'CODEX_AUTH_BLOCKED' || code === 'CODEX_QUOTA_EXHAUSTED' ||
          code === 'CODEX_EXEC_TIMEOUT') throw error;
      if (code === 'GITHUB_APP_PRIVATE_KEY_UNAVAILABLE' ||
          code === 'GITHUB_APP_AUTH_BLOCKED' ||
          code === 'GITHUB_APP_INSTALLATION_NOT_FOUND') fail('CREDENTIALS_BLOCKED');
      throw error;
    }
    let publication;
    try {
      publication = await publisher.publish(payload, report);
    } catch (error) {
      const code = String(error?.code || '');
      if (code === 'GITHUB_APP_AUTH_BLOCKED' || code === 'GITHUB_APP_PRIVATE_KEY_UNAVAILABLE' ||
          code === 'GITHUB_APP_INSTALLATION_NOT_FOUND') fail('CREDENTIALS_BLOCKED');
      fail('REVIEW_BLOCKED');
    }
    return {
      outcome: report.outcome,
      summary: report.summary,
      findings: report.findings,
      commentUrl: publication.commentUrl,
      resumeMarkerPosted: publication.resumeScheduled === true,
      alreadyPublished: publication.alreadyPublished === true,
    };
  }

  async function getHealth() {
    let githubAuthReady = false;
    try {
      await tokenProvider.getInstallationToken();
      githubAuthReady = true;
    } catch {}
    let codexAuthReady = false;
    try { codexAuthReady = (await codexAuthProbe()) === true; } catch {}
    return {
      hostVersion: HOST_VERSION,
      githubAuthReady,
      codexAuthReady,
    };
  }

  return Object.freeze({
    config,
    reviewMission,
    getHealth,
    tokenProvider,
    bundleLoader,
    codexAdapter,
    publisher,
  });
}

function defaultRuntimeConfigPath(env = process.env) {
  if (typeof env.DUAL_AI_STUDIO_NATIVE_CONFIG === 'string' &&
      env.DUAL_AI_STUDIO_NATIVE_CONFIG.trim()) return path.win32.resolve(env.DUAL_AI_STUDIO_NATIVE_CONFIG);
  if (typeof env.LOCALAPPDATA !== 'string' || !env.LOCALAPPDATA.trim()) fail('RUNTIME_CONFIG_UNAVAILABLE');
  return path.win32.join(env.LOCALAPPDATA, 'Programs', 'Dual AI Studio', 'Native Host', 'runtime-config.json');
}

function loadRuntimeConfig({ fsImpl = require('node:fs'), env = process.env } = {}) {
  const configPath = defaultRuntimeConfigPath(env);
  let stat;
  try { stat = fsImpl.statSync(configPath); } catch { fail('RUNTIME_CONFIG_UNAVAILABLE'); }
  if (!stat.isFile() || stat.size < 2 || stat.size > 16 * 1024) fail('RUNTIME_CONFIG_INVALID');
  let value;
  try { value = JSON.parse(fsImpl.readFileSync(configPath, 'utf8')); } catch { fail('RUNTIME_CONFIG_INVALID'); }
  return validateRuntimeConfig(value);
}

function createProductionNativeHost(options = {}) {
  try {
    const config = options.config || loadRuntimeConfig({ fsImpl: options.fsImpl, env: options.env });
    const runtime = createGoalOnceRuntime({ ...options, config });
    const host = createNativeMessagingHost({
      input: options.input,
      output: options.output,
      now: options.now,
      getHealth: runtime.getHealth,
      reviewMission: runtime.reviewMission,
    });
    return Object.freeze({ host, runtime, configured: true });
  } catch {
    const host = createNativeMessagingHost({
      input: options.input,
      output: options.output,
      now: options.now,
    });
    return Object.freeze({ host, runtime: null, configured: false });
  }
}

module.exports = {
  HOST_VERSION,
  GoalOnceRuntimeError,
  validateRuntimeConfig,
  createGoalOnceRuntime,
  defaultRuntimeConfigPath,
  loadRuntimeConfig,
  createProductionNativeHost,
};
