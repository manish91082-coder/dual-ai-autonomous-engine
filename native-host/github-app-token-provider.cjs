'use strict';

const crypto = require('node:crypto');

const API_ROOT = 'https://api.github.com';
const API_VERSION = '2022-11-28';
const DEFAULT_REFRESH_WINDOW_MS = 5 * 60 * 1000;
const DEFAULT_REQUEST_TIMEOUT_MS = 10 * 1000;
const MAX_APP_JWT_TTL_SECONDS = 9 * 60;
const MAX_INSTALLATION_TOKEN_LIFETIME_MS = 2 * 60 * 60 * 1000;

class GitHubAppAuthError extends Error {
  constructor(code) {
    super(code);
    this.name = 'GitHubAppAuthError';
    this.code = code;
  }
}

function fail(code) {
  throw new GitHubAppAuthError(code);
}

function base64Url(value) {
  return Buffer.from(value).toString('base64url');
}

function createAppJwt({ appId, privateKey, nowMs }) {
  if (!String(appId || '').trim()) fail('GITHUB_APP_CONFIG_MISSING');
  if (!privateKey) fail('GITHUB_APP_PRIVATE_KEY_UNAVAILABLE');

  const nowSeconds = Math.floor(nowMs / 1000);
  const header = base64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const payload = base64Url(JSON.stringify({
    iat: nowSeconds - 30,
    exp: nowSeconds + MAX_APP_JWT_TTL_SECONDS,
    iss: String(appId),
  }));
  const unsigned = `${header}.${payload}`;
  let signature;
  try {
    signature = crypto.sign('RSA-SHA256', Buffer.from(unsigned), privateKey).toString('base64url');
  } catch {
    fail('GITHUB_APP_PRIVATE_KEY_INVALID');
  }
  return `${unsigned}.${signature}`;
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    fail('GITHUB_APP_TOKEN_RESPONSE_INVALID');
  }
}

function validateConfig({ appId, installationId, repositoryId, owner, repository }) {
  if (!String(appId || '').trim() || !Number.isSafeInteger(Number(installationId)) || Number(installationId) <= 0) {
    fail('GITHUB_APP_CONFIG_INVALID');
  }
  if (!Number.isSafeInteger(Number(repositoryId)) || Number(repositoryId) <= 0) {
    fail('GITHUB_APP_REPOSITORY_ID_INVALID');
  }
  if (!/^[A-Za-z0-9_.-]+$/.test(String(owner || '')) || !/^[A-Za-z0-9_.-]+$/.test(String(repository || ''))) {
    fail('GITHUB_APP_REPOSITORY_INVALID');
  }
}

function createGitHubAppTokenProvider(options = {}) {
  const {
    appId,
    installationId,
    repositoryId,
    owner,
    repository,
    readPrivateKey,
    fetchImpl = globalThis.fetch,
    now = () => Date.now(),
    refreshWindowMs = DEFAULT_REFRESH_WINDOW_MS,
    requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
  } = options;

  validateConfig({ appId, installationId, repositoryId, owner, repository });
  if (typeof readPrivateKey !== 'function') fail('GITHUB_APP_KEY_PROVIDER_MISSING');
  if (typeof fetchImpl !== 'function') fail('GITHUB_APP_FETCH_UNAVAILABLE');
  if (!Number.isFinite(refreshWindowMs) || refreshWindowMs < 0 || refreshWindowMs > 30 * 60 * 1000) {
    fail('GITHUB_APP_REFRESH_WINDOW_INVALID');
  }
  if (!Number.isFinite(requestTimeoutMs) || requestTimeoutMs < 100 || requestTimeoutMs > 60 * 1000) {
    fail('GITHUB_APP_REQUEST_TIMEOUT_INVALID');
  }

  let cachedToken = null;
  let expiresAtMs = 0;
  let inFlight = null;
  let lastErrorCode = null;

  function cacheIsFresh(nowMs) {
    return Boolean(cachedToken) && expiresAtMs - nowMs > refreshWindowMs;
  }

  async function requestInstallationToken() {
    let privateKey;
    try {
      privateKey = await readPrivateKey();
    } catch {
      fail('GITHUB_APP_PRIVATE_KEY_UNAVAILABLE');
    }
    if (!privateKey) fail('GITHUB_APP_PRIVATE_KEY_UNAVAILABLE');

    const jwt = createAppJwt({ appId, privateKey, nowMs: now() });
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), requestTimeoutMs);
    let response;
    let bodyText = '';
    try {
      response = await fetchImpl(
        `${API_ROOT}/app/installations/${Number(installationId)}/access_tokens`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${jwt}`,
            Accept: 'application/vnd.github+json',
            'X-GitHub-Api-Version': API_VERSION,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            repository_ids: [Number(repositoryId)],
            permissions: { issues: 'write' },
          }),
          signal: controller.signal,
        },
      );
      bodyText = await response.text();
    } catch (error) {
      if (error?.name === 'AbortError') fail('GITHUB_APP_TOKEN_REQUEST_TIMEOUT');
      fail('GITHUB_APP_TOKEN_NETWORK_ERROR');
    } finally {
      clearTimeout(timeout);
    }

    if (!response?.ok) {
      if (response?.status === 401 || response?.status === 403) {
        cachedToken = null;
        expiresAtMs = 0;
        fail('GITHUB_APP_AUTH_BLOCKED');
      }
      if (response?.status === 404) fail('GITHUB_APP_INSTALLATION_NOT_FOUND');
      fail('GITHUB_APP_TOKEN_REQUEST_FAILED');
    }

    const data = parseJson(bodyText);
    const token = data?.token;
    const expiry = Date.parse(data?.expires_at || '');
    const nowMs = now();
    if (typeof token !== 'string' || token.length < 20 || /\\s/.test(token) || !Number.isFinite(expiry)) {
      fail('GITHUB_APP_TOKEN_RESPONSE_INVALID');
    }
    if (expiry <= nowMs + 30_000 || expiry > nowMs + MAX_INSTALLATION_TOKEN_LIFETIME_MS) {
      fail('GITHUB_APP_TOKEN_EXPIRY_INVALID');
    }
    if (data?.permissions?.issues !== 'write') {
      fail('GITHUB_APP_TOKEN_SCOPE_INVALID');
    }
    if (Array.isArray(data?.repositories) &&
        !data.repositories.some(item => Number(item?.id) === Number(repositoryId))) {
      fail('GITHUB_APP_TOKEN_REPOSITORY_SCOPE_INVALID');
    }

    cachedToken = token;
    expiresAtMs = expiry;
    lastErrorCode = null;
    return token;
  }

  async function getInstallationToken() {
    const nowMs = now();
    if (cacheIsFresh(nowMs)) return cachedToken;
    if (inFlight) return inFlight;

    inFlight = requestInstallationToken()
      .catch(error => {
        lastErrorCode = error instanceof GitHubAppAuthError ? error.code : 'GITHUB_APP_TOKEN_REQUEST_FAILED';
        throw error instanceof GitHubAppAuthError ? error : new GitHubAppAuthError(lastErrorCode);
      })
      .finally(() => { inFlight = null; });
    return inFlight;
  }

  function getStatus() {
    const nowMs = now();
    return {
      ready: cacheIsFresh(nowMs),
      expiresAt: expiresAtMs > 0 ? new Date(expiresAtMs).toISOString() : null,
      lastErrorCode,
      repository: `${owner}/${repository}`,
    };
  }

  function clear() {
    cachedToken = null;
    expiresAtMs = 0;
    lastErrorCode = null;
  }

  return Object.freeze({ getInstallationToken, getStatus, clear });
}

module.exports = {
  GitHubAppAuthError,
  createAppJwt,
  createGitHubAppTokenProvider,
};
