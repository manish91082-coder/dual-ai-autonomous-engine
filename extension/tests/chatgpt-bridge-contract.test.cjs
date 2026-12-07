'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const sourceRoot = process.env.DUAL_AI_EXTENSION_SOURCE;
assert.ok(sourceRoot, 'DUAL_AI_EXTENSION_SOURCE is required');
const bridgePath = path.join(sourceRoot, 'chatgpt-bridge.js');
assert.ok(fs.existsSync(bridgePath), 'Materialized ChatGPT bridge source is required');
const bridgeSource = fs.readFileSync(bridgePath, 'utf8');

function createElement({ text = '', ariaLabel = '', href = '', visible = true, disabled = false } = {}) {
  return {
    innerText: text,
    disabled,
    isConnected: true,
    tagName: 'DIV',
    getBoundingClientRect() {
      return visible ? { width: 320, height: 44 } : { width: 0, height: 0 };
    },
    getAttribute(name) {
      if (name === 'aria-label') return ariaLabel;
      if (name === 'href') return href;
      return null;
    },
  };
}

function buildBridge({ composerPresent = true, composerVisible = true, loginUi = false } = {}) {
  let messageListener;
  const consoleCalls = [];
  const composer = composerPresent ? createElement({ text: 'Synthetic composer', visible: composerVisible }) : null;
  const loginControl = loginUi
    ? createElement({ text: 'Log in', ariaLabel: 'Log in', href: '/auth/login' })
    : null;
  const root = {
    innerText: 'PRIVATE_PAGE_TEXT_SENTINEL',
    querySelectorAll() { return []; },
  };
  const document = {
    title: 'PRIVATE_PAGE_TITLE_SENTINEL',
    readyState: 'complete',
    body: root,
    querySelector(selector) {
      return selector === 'main' ? root : null;
    },
    querySelectorAll(selector) {
      if (selector === 'a,button') return loginControl ? [loginControl] : [];
      const composerSelectors = [
        'form[data-chatgpt-composer] [contenteditable="true"][role="textbox"]',
        'form[data-chatgpt-composer] [data-composer-markdown][contenteditable="true"]',
        '[data-composer-markdown][contenteditable="true"][role="textbox"]',
        '[data-testid="prompt-textarea"]',
        '#prompt-textarea',
        'div[contenteditable="true"][data-placeholder]',
        'div[contenteditable="true"][role="textbox"]',
        'div[contenteditable="true"]',
        'textarea'
      ];
      return composer && composerSelectors.includes(selector) ? [composer] : [];
    },
  };
  const context = {
    chrome: {
      runtime: {
        onMessage: {
          addListener(listener) { messageListener = listener; },
        },
      },
    },
    document,
    location: { href: 'https://chatgpt.com/c/PRIVATE_URL_SENTINEL' },
    console: {
      log(...args) { consoleCalls.push(args); },
      warn(...args) { consoleCalls.push(args); },
      error(...args) { consoleCalls.push(args); },
    },
  };

  vm.runInNewContext(bridgeSource, context, {
    filename: 'chatgpt-bridge.js',
    timeout: 1000,
  });
  assert.equal(typeof messageListener, 'function', 'Bridge message listener must register');

  function send(message) {
    let response;
    let responseCount = 0;
    const listenerReturn = messageListener(message, {}, value => {
      response = value;
      responseCount += 1;
    });
    return { listenerReturn, response, responseCount };
  }

  return { send, consoleCalls };
}

test('CHECK_STATUS reports connected only with a visible composer and no login UI', () => {
  const harness = buildBridge({ composerVisible: true, loginUi: false });
  const result = harness.send({ type: 'DUAL_AI_CHECK_STATUS' });

  assert.equal(result.listenerReturn, false, 'CHECK_STATUS must remain synchronous');
  assert.equal(result.responseCount, 1, 'CHECK_STATUS must reply exactly once');
  assert.equal(result.response.ok, true, 'Bridge status request should complete');
  assert.equal(result.response.composerReady, true, 'Visible composer should be detected');
  assert.equal(result.response.signedInLikely, true, 'Composer without login UI should pass the sign-in heuristic');
  assert.equal(result.response.diagnostics.composerReady, true, 'Diagnostics must agree with status');
  assert.ok(Number.isInteger(result.response.diagnostics.mainTextLength), 'DOM text length must be numeric');
  assert.ok(result.response.diagnostics.mainTextLength >= 0, 'DOM text length must be non-negative');
  for (const key of [
    'legacyRoleNodes', 'conversationTurnNodes', 'turnKeyNodes', 'contentSearchUnits',
    'chatgptSearchUnits', 'userBubbles', 'conversationRoleNodes', 'assistantMarkdownNodes'
  ]) {
    assert.ok(Number.isInteger(result.response.diagnostics[key]), 'DOM diagnostics must use numeric counts');
    assert.ok(result.response.diagnostics[key] >= 0, 'DOM diagnostic counts must be non-negative');
  }
  assert.deepEqual(harness.consoleCalls, [], 'Bridge must not log DOM diagnostics');
});

test('CHECK_STATUS fails closed when login UI is present even if a composer exists', () => {
  const harness = buildBridge({ composerVisible: true, loginUi: true });
  const result = harness.send({ type: 'DUAL_AI_CHECK_STATUS' });

  assert.equal(result.responseCount, 1, 'Status handler should respond');
  assert.equal(result.response.ok, true, 'Status check itself should complete');
  assert.equal(result.response.composerReady, true, 'Visible composer remains observable');
  assert.equal(result.response.signedInLikely, false, 'Login UI must prevent connected state');
  assert.deepEqual(harness.consoleCalls, [], 'No page content should be logged');
});

test('CHECK_STATUS fails closed when no visible composer exists', () => {
  const harness = buildBridge({ composerVisible: false, loginUi: false });
  const result = harness.send({ type: 'DUAL_AI_CHECK_STATUS' });

  assert.equal(result.responseCount, 1, 'Bridge should answer status request');
  assert.equal(result.response.ok, true, 'Status request may complete while disconnected');
  assert.equal(result.response.composerReady, false, 'Missing composer must be explicit');
  assert.equal(result.response.signedInLikely, false, 'Missing composer must never report connected');
  assert.deepEqual(harness.consoleCalls, [], 'No page content should be logged');
});

test('CHECK_STATUS fails closed for a composer element that is present but hidden', () => {
  const harness = buildBridge({ composerPresent: true, composerVisible: false, loginUi: false });
  const result = harness.send({ type: 'DUAL_AI_CHECK_STATUS' });

  assert.equal(result.responseCount, 1, 'Bridge should answer status request');
  assert.equal(result.response.composerReady, false, 'A zero-sized composer is not visible');
  assert.equal(result.response.signedInLikely, false, 'A hidden composer must never report connected');
  assert.deepEqual(harness.consoleCalls, [], 'No page content should be logged');
});

test('irrelevant and malformed message envelopes never invent a connected response', () => {
  const harness = buildBridge({ composerVisible: true, loginUi: false });
  const irrelevant = harness.send({ type: 'UNRECOGNIZED_ACTION', payload: { unexpected: true } });
  assert.equal(irrelevant.responseCount, 0, 'Unknown message types must be ignored');
  assert.equal(irrelevant.response, undefined, 'Unknown message types must not return synthetic success');

  const malformedEnvelope = harness.send({ payload: { type: 'DUAL_AI_CHECK_STATUS' } });
  assert.equal(malformedEnvelope.responseCount, 0, 'An envelope without a message type must be ignored');
  assert.equal(malformedEnvelope.response, undefined, 'A malformed envelope must not return a connected result');

  const malformedPayload = harness.send({ type: 'DUAL_AI_CHECK_STATUS', payload: null });
  assert.equal(malformedPayload.responseCount, 1, 'CHECK_STATUS does not depend on action payload');
  assert.equal(malformedPayload.response.signedInLikely, true, 'Only the actual DOM heuristic determines status');
  assert.deepEqual(harness.consoleCalls, [], 'No response or DOM data should be logged');
});

test('status checks keep page text, title and URL out of console output', () => {
  const harness = buildBridge({ composerVisible: true, loginUi: false });
  harness.send({ type: 'DUAL_AI_CHECK_STATUS' });
  const renderedConsole = JSON.stringify(harness.consoleCalls);

  assert.equal(harness.consoleCalls.length, 0, 'Bridge and harness must not log status response objects');
  assert.equal(renderedConsole.includes('PRIVATE_PAGE_TEXT_SENTINEL'), false);
  assert.equal(renderedConsole.includes('PRIVATE_PAGE_TITLE_SENTINEL'), false);
  assert.equal(renderedConsole.includes('PRIVATE_URL_SENTINEL'), false);
});
