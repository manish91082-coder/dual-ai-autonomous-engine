'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { PassThrough, Writable } = require('node:stream');
const {
  encodeFrame,
  decodeFrame,
} = require('../native-messaging-protocol.cjs');
const { createNativeMessagingHost } = require('../native-messaging-host.cjs');

const NOW = Date.parse('2026-12-09T14:15:00.000Z');
const ID1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ID2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const SHA = '0123456789abcdef0123456789abcdef01234567';

function request(requestId, action = 'health', payload = {}) {
  return { protocolVersion: 1, requestId, issuedAtMs: NOW, action, payload };
}

function decodeFrames(buffer) {
  const frames = [];
  let offset = 0;
  while (offset < buffer.length) {
    assert.ok(buffer.length - offset >= 4, 'output contains a complete frame header');
    const length = buffer.readUInt32LE(offset);
    assert.ok(length >= 2 && length <= 128 * 1024, 'output frame length is bounded');
    assert.ok(buffer.length - offset >= length + 4, 'output frame is complete');
    frames.push(decodeFrame(buffer.subarray(offset, offset + length + 4)));
    offset += length + 4;
  }
  return frames;
}

async function runHost(chunks, options = {}) {
  const input = new PassThrough();
  const output = new PassThrough();
  const received = [];
  output.on('data', chunk => received.push(Buffer.from(chunk)));
  const host = createNativeMessagingHost({
    input, output, now: () => NOW, ...options,
  });
  for (const chunk of chunks) input.write(chunk);
  input.end();
  await host.done;
  return decodeFrames(Buffer.concat(received));
}

test('health defaults to false readiness until real adapters are configured', async () => {
  const [response] = await runHost([encodeFrame(request(ID1))]);
  assert.deepEqual(response, {
    protocolVersion: 1,
    requestId: ID1,
    ok: true,
    result: {
      hostVersion: '0.2.0',
      githubAuthReady: false,
      codexAuthReady: false,
    },
  });
});

test('health reports only boolean readiness metadata from the injected adapter', async () => {
  const [response] = await runHost([encodeFrame(request(ID1))], {
    getHealth: async () => ({
      hostVersion: '0.2.0',
      githubAuthReady: true,
      codexAuthReady: false,
      token: 'MUST_NOT_ESCAPE',
    }),
  });
  assert.deepEqual(response.result, {
    hostVersion: '0.2.0',
    githubAuthReady: true,
    codexAuthReady: false,
  });
  assert.equal(JSON.stringify(response).includes('MUST_NOT_ESCAPE'), false);
});

test('fragmented frames are reconstructed across arbitrary chunk boundaries', async () => {
  const frame = encodeFrame(request(ID1));
  const chunks = [];
  for (let index = 0; index < frame.length; index += 3) {
    chunks.push(frame.subarray(index, Math.min(index + 3, frame.length)));
  }
  const [response] = await runHost(chunks);
  assert.equal(response.requestId, ID1);
  assert.equal(response.ok, true);
});

test('multiple frames in one chunk produce ordered responses', async () => {
  const combined = Buffer.concat([encodeFrame(request(ID1)), encodeFrame(request(ID2))]);
  const responses = await runHost([combined]);
  assert.deepEqual(responses.map(item => item.requestId), [ID1, ID2]);
  assert.ok(responses.every(item => item.ok));
});

test('replayed request IDs are rejected while the first request succeeds', async () => {
  const frame = encodeFrame(request(ID1));
  const responses = await runHost([Buffer.concat([frame, frame])]);
  assert.equal(responses.length, 2);
  assert.equal(responses[0].ok, true);
  assert.equal(responses[1].ok, false);
  assert.equal(responses[1].code, 'REPLAYED_REQUEST');
});

test('review action fails closed when no Codex adapter is configured', async () => {
  const payload = { issueNumber: 37, pullRequestNumber: 43, headSha: SHA, reviewCycle: 1 };
  const [response] = await runHost([encodeFrame(request(ID1, 'review_mission', payload))]);
  assert.deepEqual(response, {
    protocolVersion: 1,
    requestId: ID1,
    ok: false,
    code: 'REVIEW_BLOCKED',
  });
});

test('configured review adapter returns a result pinned to exact issue, PR and SHA', async () => {
  const payload = { issueNumber: 37, pullRequestNumber: 43, headSha: SHA, reviewCycle: 1 };
  const [response] = await runHost([encodeFrame(request(ID1, 'review_mission', payload))], {
    reviewMission: async received => {
      assert.deepEqual(received, payload);
      return {
        outcome: 'NEEDS_CHANGES',
        summary: 'One evidence-backed issue needs correction.',
        commentUrl: 'https://github.com/manish91082-coder/dual-ai-autonomous-engine/issues/37#issuecomment-1001',
        resumeMarkerPosted: true,
        alreadyPublished: false,
        findings: [{
          code: 'missing_test',
          severity: 'medium',
          file: 'native-host/native-messaging-host.cjs',
          evidenceRef: 'https://github.com/manish91082-coder/dual-ai-autonomous-engine/pull/43',
        }],
      };
    },
  });
  assert.equal(response.ok, true);
  assert.equal(response.result.outcome, 'NEEDS_CHANGES');
  assert.equal(response.result.issueNumber, 37);
  assert.equal(response.result.pullRequestNumber, 43);
  assert.equal(response.result.headSha, SHA);
  assert.equal(response.result.resumeMarkerPosted, true);
  assert.equal(response.result.commentUrl, 'https://github.com/manish91082-coder/dual-ai-autonomous-engine/issues/37#issuecomment-1001');
  assert.equal(response.result.alreadyPublished, false);
  assert.equal(response.result.resumeMarkerPosted, true);
  assert.equal(response.result.commentUrl, 'https://github.com/manish91082-coder/dual-ai-autonomous-engine/issues/37#issuecomment-1001');
});

test('handler errors are redacted and never serialize private error details', async () => {
  const [response] = await runHost([encodeFrame(request(ID1, 'review_mission', {
    issueNumber: 37, pullRequestNumber: 43, headSha: SHA, reviewCycle: 1,
  }))], {
    reviewMission: async () => {
      const error = new Error('PRIVATE_TOKEN_SENTINEL_DO_NOT_RETURN');
      error.code = 'UNKNOWN_PRIVATE_ERROR';
      throw error;
    },
  });
  assert.equal(response.ok, false);
  assert.equal(response.code, 'INTERNAL_ERROR');
  assert.equal(JSON.stringify(response).includes('PRIVATE_TOKEN_SENTINEL'), false);
});

test('invalid UTF-8 within a valid length-prefixed frame returns a redacted frame error', async () => {
  const invalid = Buffer.from([2, 0, 0, 0, 0xc3, 0x28]);
  const [response] = await runHost([invalid]);
  assert.equal(response.ok, false);
  assert.equal(response.code, 'INVALID_FRAME');
});

test('partial frame at end-of-input returns INVALID_FRAME', async () => {
  const frame = encodeFrame(request(ID1));
  const [response] = await runHost([frame.subarray(0, 6)]);
  assert.equal(response.ok, false);
  assert.equal(response.code, 'INVALID_FRAME');
});

test('oversized frame header fails closed and does not invoke a handler', async () => {
  const header = Buffer.alloc(4);
  header.writeUInt32LE(128 * 1024 + 1, 0);
  let called = false;
  const responses = await runHost([header], {
    getHealth: async () => {
      called = true;
      return { hostVersion: '0.2.0', githubAuthReady: false, codexAuthReady: false };
    },
  });
  assert.equal(responses.length, 1);
  assert.equal(responses[0].code, 'INVALID_FRAME');
  assert.equal(called, false);
});

test('handler results are serialized in request order even when the first handler is slower', async () => {
  const started = [];
  const combined = Buffer.concat([encodeFrame(request(ID1)), encodeFrame(request(ID2))]);
  const responses = await runHost([combined], {
    getHealth: async () => {
      started.push('start');
      if (started.length === 1) await new Promise(resolve => setTimeout(resolve, 25));
      started.push('finish');
      return { hostVersion: '0.2.0', githubAuthReady: false, codexAuthReady: false };
    },
  });
  assert.deepEqual(responses.map(item => item.requestId), [ID1, ID2]);
  assert.deepEqual(started, ['start', 'finish', 'start', 'finish']);
});


test('output backpressure is respected while preserving response order', async () => {
  const input = new PassThrough();
  const received = [];
  const output = new Writable({
    highWaterMark: 1,
    write(chunk, _encoding, callback) {
      received.push(Buffer.from(chunk));
      setTimeout(callback, 5);
    },
  });
  const host = createNativeMessagingHost({ input, output, now: () => NOW });
  input.end(Buffer.concat([encodeFrame(request(ID1)), encodeFrame(request(ID2))]));
  await host.done;
  const responses = decodeFrames(Buffer.concat(received));
  assert.deepEqual(responses.map(item => item.requestId), [ID1, ID2]);
});

test('malformed JSON is answered safely and a following valid frame still works', async () => {
  const badJson = Buffer.concat([
    Buffer.from([4, 0, 0, 0]),
    Buffer.from('{bad', 'utf8'),
  ]);
  const responses = await runHost([Buffer.concat([badJson, encodeFrame(request(ID2))])]);
  assert.equal(responses[0].ok, false);
  assert.equal(responses[0].code, 'INVALID_FRAME');
  assert.equal(responses[1].requestId, ID2);
  assert.equal(responses[1].ok, true);
});
