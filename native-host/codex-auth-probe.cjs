'use strict';

const { spawnSync } = require('node:child_process');

const DEFAULT_TIMEOUT_MS = 8_000;
const MAX_OUTPUT_BYTES = 8 * 1024;

function createCodexWslAuthProbe({
  distribution,
  codexPath,
  wslExe = process.env.SystemRoot
    ? require('node:path').win32.join(process.env.SystemRoot, 'System32', 'wsl.exe')
    : 'wsl.exe',
  spawnSyncImpl = spawnSync,
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  if (typeof distribution !== 'string' || !/^[A-Za-z0-9._-]{1,64}$/.test(distribution) ||
      typeof codexPath !== 'string' || !/^\/[A-Za-z0-9._/-]{1,180}$/.test(codexPath) ||
      codexPath.split('/').some(part => part === '..') ||
      typeof wslExe !== 'string' || !wslExe.length || wslExe.length > 260 ||
      typeof spawnSyncImpl !== 'function' ||
      !Number.isFinite(timeoutMs) || timeoutMs < 100 || timeoutMs > 30_000) {
    throw new TypeError('CODEX_AUTH_PROBE_CONFIG_INVALID');
  }

  return async function probeCodexChatGPTAuth() {
    let result;
    try {
      result = spawnSyncImpl(wslExe, [
        '-d', distribution, '--exec', codexPath, 'login', 'status',
      ], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: timeoutMs,
        maxBuffer: MAX_OUTPUT_BYTES,
        stdio: ['ignore', 'pipe', 'ignore'],
        env: { PATH: process.env.PATH || '' },
      });
    } catch {
      return false;
    }
    if (!result || result.error || result.status !== 0 ||
        Buffer.byteLength(String(result.stdout || ''), 'utf8') > MAX_OUTPUT_BYTES) return false;

    // Codex login status reports the active auth method. Do not retain or log
    // stdout: it may contain account identity details. API-key sessions are
    // deliberately rejected because the product uses the ChatGPT Go allowance.
    const status = String(result.stdout || '');
    return /\bChatGPT\b/i.test(status) && !/\bAPI[\s-]?key\b/i.test(status);
  };
}

module.exports = { DEFAULT_TIMEOUT_MS, createCodexWslAuthProbe };
