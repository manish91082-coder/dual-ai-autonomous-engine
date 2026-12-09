'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  EXPECTED_EXTENSION_ORIGIN,
  validateHostArguments,
} = require('../host-launch-policy.cjs');

test('accepts only the exact existing extension origin', () => {
  assert.deepEqual(validateHostArguments([EXPECTED_EXTENSION_ORIGIN]), {
    ok: true, parentWindow: null,
  });
});

test('accepts Chrome Windows parent-window handle in its documented decimal form', () => {
  assert.deepEqual(validateHostArguments([
    EXPECTED_EXTENSION_ORIGIN, '--parent-window=0',
  ]), { ok: true, parentWindow: '0' });
  assert.deepEqual(validateHostArguments([
    EXPECTED_EXTENSION_ORIGIN, '--parent-window=184467',
  ]), { ok: true, parentWindow: '184467' });
});

test('rejects a different extension origin without reflecting it', () => {
  const result = validateHostArguments(['chrome-extension://attacker/']);
  assert.deepEqual(result, { ok: false, code: 'NATIVE_HOST_ORIGIN_REJECTED' });
  assert.equal(JSON.stringify(result).includes('attacker'), false);
});

test('rejects origin prefix/suffix tricks and case changes', () => {
  const candidates = [
    EXPECTED_EXTENSION_ORIGIN + 'attacker',
    EXPECTED_EXTENSION_ORIGIN.replace(/\/$/, ''),
    EXPECTED_EXTENSION_ORIGIN.toUpperCase(),
    'chrome-extension://bblogjmaoligcidaldejplhjnodplnmm.evil/',
  ];
  for (const candidate of candidates) {
    assert.equal(validateHostArguments([candidate]).ok, false);
  }
});

test('rejects extra, duplicate or non-decimal command-line arguments', () => {
  const candidates = [
    [],
    [EXPECTED_EXTENSION_ORIGIN, '--parent-window=-1'],
    [EXPECTED_EXTENSION_ORIGIN, '--parent-window=0;whoami'],
    [EXPECTED_EXTENSION_ORIGIN, '--parent-window=01'],
    [EXPECTED_EXTENSION_ORIGIN, '--parent-window=1', 'extra'],
    [EXPECTED_EXTENSION_ORIGIN, '--exec=cmd.exe'],
  ];
  for (const args of candidates) {
    assert.equal(validateHostArguments(args).ok, false);
  }
});

test('rejects non-array inputs', () => {
  assert.deepEqual(validateHostArguments(null), {
    ok: false, code: 'NATIVE_HOST_ARGUMENTS_INVALID',
  });
});
