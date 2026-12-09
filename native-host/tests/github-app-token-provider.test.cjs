'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const {
  GitHubAppAuthError,
  createAppJwt,
  createGitHubAppTokenProvider,
} = require('../github-app-token-provider.cjs');

function keyPair() {
  return crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
}

function decodeSegment(value) {
  return JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
}

function response({ token = 'INSTALLATION_TOKEN_SENTINEL_ONE', expiresAt, status = 201,
  permissions = { issues: 'write' }, repositories = [{ id: 123456789 }] } = {}) {
  const body = status >= 200 && status < 300
    ? { token, expires_at: expiresAt, permissions, repositories }
    : { message: 'PRIVATE_ERROR_BODY_SHOULD_NOT_ESCAPE' };
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() { return JSON.stringify(body); },
  };
}

function makeProvider(overrides = {}) {
  const pair = overrides.pair || keyPair();
  let nowMs = overrides.nowMs ?? Date.parse('2026-12-09T13:30:00.000Z');
  let calls = 0;
  let keyReads = 0;
  const requests = [];
  const tokenSequence = overrides.tokenSequence || [
    'INSTALLATION_TOKEN_SENTINEL_ONE',
    'INSTALLATION_TOKEN_SENTINEL_TWO',
  ];
  const fetchImpl = overrides.fetchImpl || (async (url, options) => {
    calls += 1;
    requests.push({ url, options });
    const token = tokenSequence[Math.min(calls - 1, tokenSequence.length - 1)];
    return response({
      token,
      expiresAt: new Date(nowMs + (overrides.lifetimeMs ?? 60 * 60 * 1000)).toISOString(),
      status: overrides.status ?? 201,
      permissions: overrides.permissions ?? { issues: 'write' },
      repositories: overrides.repositories ?? [{ id: 123456789 }],
    });
  });
  const provider = createGitHubAppTokenProvider({
    appId: '987654',
    installationId: 555111,
    repositoryId: 123456789,
    owner: 'manish91082-coder',
    repository: 'dual-ai-autonomous-engine',
    readPrivateKey: async () => { keyReads += 1; return pair.privateKey; },
    fetchImpl,
    now: () => nowMs,
    refreshWindowMs: overrides.refreshWindowMs ?? 5 * 60 * 1000,
    requestTimeoutMs: overrides.requestTimeoutMs ?? 1000,
  });
  return {
    provider, pair, requests,
    get calls() { return calls; },
    get keyReads() { return keyReads; },
    setNow(value) { nowMs = value; },
    getNow() { return nowMs; },
  };
}

test('App JWT uses RS256 with short-lived claims and verifies against the generated key', () => {
  const pair = keyPair();
  const nowMs = Date.parse('2026-12-09T13:30:00.000Z');
  const jwt = createAppJwt({ appId: '987654', privateKey: pair.privateKey, nowMs });
  const parts = jwt.split('.');
  assert.equal(parts.length, 3);
  const header = decodeSegment(parts[0]);
  const payload = decodeSegment(parts[1]);
  assert.deepEqual(header, { alg: 'RS256', typ: 'JWT' });
  assert.equal(payload.iss, '987654');
  assert.equal(payload.iat, Math.floor(nowMs / 1000) - 30);
  assert.equal(payload.exp - payload.iat, 9 * 60 + 30);
  assert.equal(crypto.verify('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`), pair.publicKey,
    Buffer.from(parts[2], 'base64url')), true);
});

test('installation request is repository-ID scoped and requests only issues:write', async () => {
  const h = makeProvider();
  const token = await h.provider.getInstallationToken();
  assert.equal(token, 'INSTALLATION_TOKEN_SENTINEL_ONE');
  assert.equal(h.calls, 1);
  assert.equal(h.keyReads, 1);
  const request = h.requests[0];
  assert.equal(request.url, 'https://api.github.com/app/installations/555111/access_tokens');
  assert.equal(request.options.method, 'POST');
  assert.match(request.options.headers.Authorization, /^Bearer [A-Za-z0-9._-]+$/);
  assert.deepEqual(JSON.parse(request.options.body), {
    repository_ids: [123456789],
    permissions: { issues: 'write' },
  });
  assert.equal(JSON.stringify(h.provider.getStatus()).includes(token), false);
  assert.equal(JSON.stringify(request.options.body).includes('PRIVATE'), false);
});

test('cached installation token is reused outside the refresh safety window', async () => {
  const h = makeProvider();
  const first = await h.provider.getInstallationToken();
  const second = await h.provider.getInstallationToken();
  assert.equal(second, first);
  assert.equal(h.calls, 1);
  assert.equal(h.keyReads, 1);
  assert.equal(h.provider.getStatus().ready, true);
});

test('installation token is silently refreshed inside the five-minute safety window', async () => {
  const h = makeProvider();
  const first = await h.provider.getInstallationToken();
  h.setNow(h.getNow() + 56 * 60 * 1000);
  const second = await h.provider.getInstallationToken();
  assert.notEqual(second, first);
  assert.equal(second, 'INSTALLATION_TOKEN_SENTINEL_TWO');
  assert.equal(h.calls, 2);
  assert.equal(h.keyReads, 2);
});

test('concurrent token requests share one in-flight GitHub App exchange', async () => {
  let release;
  let calls = 0;
  const pair = keyPair();
  const h = makeProvider({ fetchImpl: async () => {
    calls += 1;
    await new Promise(resolve => { release = resolve; });
    return response({ expiresAt: new Date(Date.parse('2026-12-09T14:30:00.000Z')).toISOString() });
  }, pair });
  const first = h.provider.getInstallationToken();
  const second = h.provider.getInstallationToken();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 1);
  release();
  const [a, b] = await Promise.all([first, second]);
  assert.equal(a, b);
  assert.equal(calls, 1);
});

test('missing private key fails closed without calling GitHub', async () => {
  const provider = createGitHubAppTokenProvider({
    appId: '987654', installationId: 555111, repositoryId: 123456789,
    owner: 'manish91082-coder', repository: 'dual-ai-autonomous-engine',
    readPrivateKey: async () => '', fetchImpl: async () => { throw new Error('must not fetch'); },
  });
  await assert.rejects(provider.getInstallationToken(), error => {
    assert.ok(error instanceof GitHubAppAuthError);
    assert.equal(error.code, 'GITHUB_APP_PRIVATE_KEY_UNAVAILABLE');
    assert.equal(error.message.includes('must not fetch'), false);
    return true;
  });
});

test('revoked installation authorization returns a redacted blocked state', async () => {
  const h = makeProvider({ status: 403 });
  await assert.rejects(h.provider.getInstallationToken(), error => {
    assert.equal(error.code, 'GITHUB_APP_AUTH_BLOCKED');
    assert.equal(error.message.includes('PRIVATE_ERROR_BODY'), false);
    return true;
  });
  const status = h.provider.getStatus();
  assert.equal(status.ready, false);
  assert.equal(status.lastErrorCode, 'GITHUB_APP_AUTH_BLOCKED');
  assert.equal(JSON.stringify(status).includes('INSTALLATION_TOKEN'), false);
});

test('missing installation is surfaced as a single non-secret blocked state', async () => {
  const h = makeProvider({ status: 404 });
  await assert.rejects(h.provider.getInstallationToken(), error => {
    assert.equal(error.code, 'GITHUB_APP_INSTALLATION_NOT_FOUND');
    assert.equal(error.message.includes('PRIVATE_ERROR_BODY'), false);
    return true;
  });
});

test('token with embedded whitespace is rejected before caching', async () => {
  const h = makeProvider({ tokenSequence: ['TOKEN_WITH INTERNAL SPACE_SENTINEL'] });
  await assert.rejects(h.provider.getInstallationToken(), error =>
    error.code === 'GITHUB_APP_TOKEN_RESPONSE_INVALID');
  assert.equal(h.provider.getStatus().ready, false);
});

test('GitHub token request timeout is redacted and does not expose transport detail', async () => {
  const pair = keyPair();
  const provider = createGitHubAppTokenProvider({
    appId: '987654', installationId: 555111, repositoryId: 123456789,
    owner: 'manish91082-coder', repository: 'dual-ai-autonomous-engine',
    readPrivateKey: async () => pair.privateKey,
    requestTimeoutMs: 100,
    fetchImpl: async (_url, options) => new Promise((_resolve, reject) => {
      options.signal.addEventListener('abort', () => {
        const error = new Error('PRIVATE_TRANSPORT_DETAIL');
        error.name = 'AbortError';
        reject(error);
      }, { once: true });
    }),
  });
  await assert.rejects(provider.getInstallationToken(), error => {
    assert.equal(error.code, 'GITHUB_APP_TOKEN_REQUEST_TIMEOUT');
    assert.equal(error.message.includes('PRIVATE_TRANSPORT_DETAIL'), false);
    return true;
  });
});
test('malformed, expired or over-scoped responses are rejected', async t => {
  await t.test('malformed response', async () => {
    const h = makeProvider({ fetchImpl: async () => ({ ok: true, status: 201, async text() { return '{bad'; } }) });
    await assert.rejects(h.provider.getInstallationToken(), error => error.code === 'GITHUB_APP_TOKEN_RESPONSE_INVALID');
  });
  await t.test('expired response', async () => {
    const h = makeProvider({ lifetimeMs: 1000 });
    await assert.rejects(h.provider.getInstallationToken(), error => error.code === 'GITHUB_APP_TOKEN_EXPIRY_INVALID');
  });
  await t.test('wrong permission scope', async () => {
    const h = makeProvider({ permissions: { issues: 'read' } });
    await assert.rejects(h.provider.getInstallationToken(), error => error.code === 'GITHUB_APP_TOKEN_SCOPE_INVALID');
  });
  await t.test('wrong repository scope', async () => {
    const h = makeProvider({ repositories: [{ id: 987654321 }] });
    await assert.rejects(h.provider.getInstallationToken(), error => error.code === 'GITHUB_APP_TOKEN_REPOSITORY_SCOPE_INVALID');
  });
});

test('clear removes only in-memory installation token state', async () => {
  const h = makeProvider();
  await h.provider.getInstallationToken();
  h.provider.clear();
  assert.equal(h.provider.getStatus().ready, false);
  assert.equal(h.provider.getStatus().expiresAt, null);
  assert.equal(h.provider.getStatus().lastErrorCode, null);
});
