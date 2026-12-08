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


// A separate, realistic DOM harness covers the data-bearing bridge actions.
// It executes the actual materialized v2.3.0 bridge source, not a copied implementation.
class ContractTextArea {
  constructor() {
    this._value = "";
    this.tagName = "TEXTAREA";
    this.disabled = false;
    this.isConnected = true;
    this.focusCount = 0;
    this.events = [];
    this.clickCount = 0;
  }
  get value() { return this._value; }
  set value(value) { this._value = String(value); }
  focus() { this.focusCount += 1; }
  getBoundingClientRect() { return { width: 320, height: 44 }; }
  dispatchEvent(event) { this.events.push(event); return true; }
  getAttribute() { return null; }
}

class ContractInputEvent {
  constructor(type, init = {}) {
    this.type = type;
    this.bubbles = Boolean(init.bubbles);
    this.inputType = init.inputType || "";
    this.data = init.data ?? null;
  }
}

function createMessageNode({ role, text, id, position, keyedRole }) {
  const attrs = {
    "data-message-author-role": role || null,
    "data-message-id": id || null,
    "data-content-search-unit-key": keyedRole ? `unit:${id}:${keyedRole}` : null,
  };
  return {
    position,
    innerText: text,
    textContent: text,
    getAttribute(name) { return attrs[name] ?? null; },
    closest() { return null; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    cloneNode() {
      return {
        innerText: text,
        textContent: text,
        querySelectorAll() { return []; },
      };
    },
    compareDocumentPosition(other) {
      if (this.position < other.position) return 4; // DOCUMENT_POSITION_FOLLOWING
      if (this.position > other.position) return 2; // DOCUMENT_POSITION_PRECEDING
      return 0;
    },
  };
}

function buildDataBridge({ messages = [], composer = null, fastTimeout = false } = {}) {
  let messageListener;
  let fakeNow = 0;
  const consoleCalls = [];
  const root = {
    innerText: "SYNTHETIC_VISIBLE_CONVERSATION",
    querySelectorAll(selector) {
      if (selector.includes("data-message-author-role") ||
          selector.includes("data-content-search-unit-key") ||
          selector.includes("data-chatgpt-search-unit-key") ||
          selector.includes("data-user-message-bubble")) {
        return messages;
      }
      return [];
    },
  };
  const composerSelectors = new Set([
    'form[data-chatgpt-composer] [contenteditable="true"][role="textbox"]',
    'form[data-chatgpt-composer] [data-composer-markdown][contenteditable="true"]',
    '[data-composer-markdown][contenteditable="true"][role="textbox"]',
    '[data-testid="prompt-textarea"]',
    '#prompt-textarea',
    'div[contenteditable="true"][data-placeholder]',
    'div[contenteditable="true"][role="textbox"]',
    'div[contenteditable="true"]',
    'textarea',
  ]);
  const document = {
    title: "Synthetic ChatGPT conversation",
    readyState: "complete",
    body: root,
    querySelector(selector) { return selector === "main" ? root : null; },
    querySelectorAll(selector) {
      if (selector === "a,button") return [];
      if (composerSelectors.has(selector) && composer) return [composer];
      return [];
    },
    execCommand() { return false; },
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
    location: { href: "https://chatgpt.com/c/SYNTHETIC_CONVERSATION" },
    Node: { DOCUMENT_POSITION_FOLLOWING: 4, DOCUMENT_POSITION_PRECEDING: 2 },
    HTMLTextAreaElement: ContractTextArea,
    InputEvent: ContractInputEvent,
    Date: { now: () => { if (!fastTimeout) return Date.now(); fakeNow += 20000; return fakeNow; } },
    setInterval,
    clearInterval,
    console: {
      log(...args) { consoleCalls.push(args); },
      warn(...args) { consoleCalls.push(args); },
      error(...args) { consoleCalls.push(args); },
    },
  };
  vm.runInNewContext(bridgeSource, context, {
    filename: "chatgpt-bridge.js",
    timeout: 1000,
  });
  assert.equal(typeof messageListener, "function", "Bridge message listener must register");

  function send(message) {
    let response;
    let responseCount = 0;
    const listenerReturn = messageListener(message, {}, value => {
      response = value;
      responseCount += 1;
    });
    return { listenerReturn, response, responseCount };
  }

  function sendAsync(message) {
    return new Promise(resolve => {
      let responseCount = 0;
      const listenerReturn = messageListener(message, {}, value => {
        responseCount += 1;
        resolve({ listenerReturn, response: value, responseCount });
      });
      if (listenerReturn !== true && responseCount === 0) {
        resolve({ listenerReturn, response: undefined, responseCount });
      }
    });
  }

  return { send, sendAsync, consoleCalls };
}

test("IMPORT_HISTORY returns visible messages in document order and deduplicates structural IDs", () => {
  const messages = [
    createMessageNode({ role: "user", text: "  User question\u00a0", id: "u-1", position: 1 }),
    createMessageNode({ role: "assistant", text: "Assistant answer", id: "a-1", position: 2 }),
    createMessageNode({ role: "assistant", text: "Duplicate rendering of answer", id: "a-1", position: 3 }),
    createMessageNode({ role: "user", text: "Follow-up question", id: "u-2", position: 4 }),
  ];
  const harness = buildDataBridge({ messages });
  const result = harness.send({ type: "DUAL_AI_IMPORT_HISTORY" });

  assert.equal(result.listenerReturn, false, "History import must remain synchronous");
  assert.equal(result.responseCount, 1, "History import must reply exactly once");
  assert.equal(result.response.ok, true);
  assert.equal(result.response.totalVisible, 3, "Duplicate structural message IDs must be removed");
  assert.deepEqual(
    Array.from(result.response.messages, item => [item.role, item.text]),
    [
      ["user", "User question"],
      ["assistant", "Assistant answer"],
      ["user", "Follow-up question"],
    ],
  );
  assert.deepEqual(harness.consoleCalls, [], "Conversation text must not be logged");
});

test("IMPORT_HISTORY recognizes the current content-search-unit role markers", () => {
  const messages = [
    createMessageNode({ keyedRole: "user", text: "Question from user", id: "turn-1", position: 1 }),
    createMessageNode({ keyedRole: "assistant", text: "Answer from assistant", id: "turn-2", position: 2 }),
  ];
  const harness = buildDataBridge({ messages });
  const result = harness.send({ type: "DUAL_AI_IMPORT_HISTORY" });

  assert.equal(result.response.ok, true);
  assert.deepEqual(
    Array.from(result.response.messages, item => item.role),
    ["user", "assistant"],
  );
  assert.equal(result.response.totalVisible, 2);
});

test("IMPORT_HISTORY returns only the latest 80 messages and preserves the total visible count", () => {
  const messages = Array.from({ length: 85 }, (_, index) => createMessageNode({
    role: index % 2 === 0 ? "user" : "assistant",
    text: `Visible message ${index}`,
    id: `message-${index}`,
    position: index,
  }));
  const harness = buildDataBridge({ messages });
  const result = harness.send({ type: "DUAL_AI_IMPORT_HISTORY" });

  assert.equal(result.response.ok, true);
  assert.equal(result.response.totalVisible, 85);
  assert.equal(result.response.messages.length, 80);
  assert.equal(result.response.messages[0].text, "Visible message 5");
  assert.equal(result.response.messages[79].text, "Visible message 84");
});

test("IMPORT_HISTORY fails closed when no visible conversation messages exist", () => {
  const harness = buildDataBridge();
  const result = harness.send({ type: "DUAL_AI_IMPORT_HISTORY" });

  assert.equal(result.response.ok, false);
  assert.equal(result.response.messages.length, 0);
  assert.equal(result.response.totalVisible, 0);
  assert.match(result.response.error, /no conversation messages/i);
  assert.deepEqual(harness.consoleCalls, []);
});

test("IMPORT_LAST returns the latest assistant answer, not a later user message", () => {
  const messages = [
    createMessageNode({ role: "user", text: "First question", id: "u-1", position: 1 }),
    createMessageNode({ role: "assistant", text: "First answer", id: "a-1", position: 2 }),
    createMessageNode({ role: "user", text: "Second question", id: "u-2", position: 3 }),
    createMessageNode({ role: "assistant", text: "Final answer", id: "a-2", position: 4 }),
    createMessageNode({ role: "user", text: "A later user draft", id: "u-3", position: 5 }),
  ];
  const harness = buildDataBridge({ messages });
  const result = harness.send({ type: "DUAL_AI_IMPORT_LAST" });

  assert.equal(result.response.ok, true);
  assert.equal(result.response.text, "Final answer");
  assert.equal(result.response.count, 2, "Count must represent visible assistant messages");
  assert.deepEqual(harness.consoleCalls, []);
});

test("IMPORT_LAST fails closed when no assistant answer is visible", () => {
  const messages = [
    createMessageNode({ role: "user", text: "Question awaiting response", id: "u-1", position: 1 }),
  ];
  const harness = buildDataBridge({ messages });
  const result = harness.send({ type: "DUAL_AI_IMPORT_LAST" });

  assert.equal(result.response.ok, false);
  assert.equal(result.response.text, "");
  assert.match(result.response.error, /no assistant messages/i);
});

test("FILL_PROMPT inserts text into the textarea but never presses Send", async () => {
  const editor = new ContractTextArea();
  const harness = buildDataBridge({ composer: editor });
  const prompt = "Review the shared project contract and identify the next acceptance gate.";
  const result = await harness.sendAsync({
    type: "DUAL_AI_FILL_PROMPT",
    payload: { prompt, files: [] },
  });

  assert.equal(result.listenerReturn, true, "FILL_PROMPT must keep its asynchronous response channel open");
  assert.equal(result.responseCount, 1, "FILL_PROMPT must respond exactly once");
  assert.equal(result.response.ok, true);
  assert.equal(editor.value, prompt);
  assert.equal(editor.focusCount, 1, "The selected composer must receive focus");
  assert.equal(editor.events.length, 1, "Insertion must dispatch one input event");
  assert.equal(editor.events[0].type, "input");
  assert.equal(editor.events[0].inputType, "insertText");
  assert.equal(editor.events[0].data, prompt);
  assert.equal(editor.clickCount, 0, "The bridge must never click or activate Send");
  assert.match(result.response.message, /press Send yourself/i);
  assert.deepEqual(harness.consoleCalls, []);
});

test("FILL_PROMPT fails closed when the composer is absent and does not send anything", async () => {
  const harness = buildDataBridge({ fastTimeout: true });
  const result = await harness.sendAsync({
    type: "DUAL_AI_FILL_PROMPT",
    payload: { prompt: "This must not be sent.", files: [] },
  });

  assert.equal(result.listenerReturn, true);
  assert.equal(result.responseCount, 1);
  assert.equal(result.response.ok, false);
  assert.match(result.response.error, /could not find the ChatGPT message composer/i);
});
