'use strict';

const {
  MAX_FRAME_BYTES,
  NativeProtocolError,
  ReplayGuard,
  encodeFrame,
  decodeFrame,
  validateRequest,
  makeErrorResponse,
  makeHealthResponse,
  makeReviewResponse,
} = require('./native-messaging-protocol.cjs');

const HOST_VERSION = '0.1.0';
const ALLOWED_ERRORS = new Set([
  'INVALID_FRAME', 'INVALID_REQUEST', 'UNSUPPORTED_PROTOCOL', 'STALE_REQUEST',
  'REPLAYED_REQUEST', 'REPLAY_CACHE_FULL', 'UNSUPPORTED_ACTION', 'REVIEW_SCOPE_INVALID',
  'CREDENTIALS_BLOCKED', 'CODEX_AUTH_BLOCKED', 'CODEX_QUOTA_EXHAUSTED',
  'REVIEW_BLOCKED', 'INTERNAL_ERROR',
  'WSL_UNAVAILABLE', 'CODEX_CONFIG_INVALID', 'CODEX_EXEC_TIMEOUT', 'CODEX_EXEC_FAILED',
  'CODEX_OUTPUT_INVALID', 'REVIEW_BUNDLE_INVALID', 'REVIEW_BUNDLE_UNAVAILABLE', 'GITHUB_APP_AUTH_BLOCKED',
]);

function safeErrorCode(error) {
  const code = error && typeof error.code === 'string' ? error.code : '';
  return ALLOWED_ERRORS.has(code) ? code : 'INTERNAL_ERROR';
}

function validRequestId(value) {
  return typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function waitForDrain(output) {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      output.removeListener('drain', onDrain);
      output.removeListener('error', onError);
      output.removeListener('close', onClose);
    };
    const onDrain = () => { cleanup(); resolve(); };
    const onError = () => { cleanup(); reject(new Error('NATIVE_OUTPUT_UNAVAILABLE')); };
    const onClose = () => { cleanup(); reject(new Error('NATIVE_OUTPUT_CLOSED')); };
    output.once('drain', onDrain);
    output.once('error', onError);
    output.once('close', onClose);
  });
}

function createNativeMessagingHost({
  input = process.stdin,
  output = process.stdout,
  now = () => Date.now(),
  replayGuard = new ReplayGuard({ now }),
  getHealth = async () => ({
    hostVersion: HOST_VERSION,
    githubAuthReady: false,
    codexAuthReady: false,
  }),
  reviewMission = null,
} = {}) {
  if (!input || typeof input.on !== 'function' ||
      !output || typeof output.write !== 'function') {
    throw new TypeError('Native Messaging host requires readable input and writable output streams');
  }

  let buffered = Buffer.alloc(0);
  let pending = Promise.resolve();
  let accepting = true;
  let finished = false;
  let fatalFrame = false;
  let resolveDone;
  let rejectDone;
  const done = new Promise((resolve, reject) => {
    resolveDone = resolve;
    rejectDone = reject;
  });

  async function writeResponse(value) {
    const frame = encodeFrame(value);
    if (!output.write(frame)) await waitForDrain(output);
  }

  async function handleFrame(frame) {
    let decoded;
    let requestId = null;
    try {
      decoded = decodeFrame(frame);
      if (validRequestId(decoded.requestId)) requestId = decoded.requestId;
      const request = validateRequest(decoded, { now, replayGuard });

      if (request.action === 'health') {
        const status = await getHealth();
        await writeResponse(makeHealthResponse(request.requestId, {
          hostVersion: status && typeof status.hostVersion === 'string' ? status.hostVersion : HOST_VERSION,
          githubAuthReady: Boolean(status && status.githubAuthReady === true),
          codexAuthReady: Boolean(status && status.codexAuthReady === true),
        }));
        return;
      }

      if (request.action === 'review_mission') {
        if (typeof reviewMission !== 'function') {
          throw new NativeProtocolError('REVIEW_BLOCKED');
        }
        const report = await reviewMission(request.payload);
        await writeResponse(makeReviewResponse(request, report));
        return;
      }

      throw new NativeProtocolError('UNSUPPORTED_ACTION');
    } catch (error) {
      await writeResponse(makeErrorResponse(requestId, safeErrorCode(error)));
    }
  }

  function enqueueFrame(frame) {
    pending = pending.then(() => handleFrame(frame));
    pending = pending.catch(() => {
      accepting = false;
      fatalFrame = true;
    });
  }

  function enqueueError(code) {
    pending = pending.then(() => writeResponse(makeErrorResponse(null, code)));
    pending = pending.catch(() => {
      accepting = false;
      fatalFrame = true;
    });
  }

  function appendChunk(chunk) {
    if (!accepting || fatalFrame) return;
    if (!Buffer.isBuffer(chunk)) chunk = Buffer.from(chunk);
    if (chunk.length === 0) return;
    buffered = buffered.length ? Buffer.concat([buffered, chunk]) : Buffer.from(chunk);

    while (accepting && buffered.length >= 4) {
      const declaredLength = buffered.readUInt32LE(0);
      if (declaredLength < 2 || declaredLength > MAX_FRAME_BYTES) {
        accepting = false;
        fatalFrame = true;
        buffered = Buffer.alloc(0);
        enqueueError('INVALID_FRAME');
        pending = pending.finally(() => {
          if (typeof input.destroy === 'function' && !input.destroyed) input.destroy();
        });
        return;
      }

      const frameLength = declaredLength + 4;
      if (buffered.length < frameLength) break;
      const frame = buffered.subarray(0, frameLength);
      buffered = buffered.subarray(frameLength);
      enqueueFrame(frame);
    }

    if (buffered.length > MAX_FRAME_BYTES + 4) {
      accepting = false;
      fatalFrame = true;
      buffered = Buffer.alloc(0);
      enqueueError('INVALID_FRAME');
      pending = pending.finally(() => {
        if (typeof input.destroy === 'function' && !input.destroyed) input.destroy();
      });
    }
  }

  function finishInput() {
    if (finished) return;
    finished = true;
    accepting = false;
    if (buffered.length > 0 && !fatalFrame) {
      buffered = Buffer.alloc(0);
      enqueueError('INVALID_FRAME');
    }
    pending.then(resolveDone, rejectDone);
  }

  input.on('data', appendChunk);
  input.once('end', finishInput);
  input.once('close', finishInput);
  input.once('error', () => {
    accepting = false;
    enqueueError('INTERNAL_ERROR');
    finishInput();
  });

  return Object.freeze({
    done,
    getStatus: () => Object.freeze({
      accepting,
      bufferedBytes: buffered.length,
      replayEntries: replayGuard.seen.size,
    }),
  });
}

if (require.main === module) {
  // Fail closed until credential and Codex adapters are connected by reviewed code.
  createNativeMessagingHost().done.catch(() => {
    process.exitCode = 1;
  });
}

module.exports = { HOST_VERSION, createNativeMessagingHost, safeErrorCode };
