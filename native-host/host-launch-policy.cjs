'use strict';

const EXPECTED_EXTENSION_ORIGIN = 'chrome-extension://bblogjmaoligcidaldejplhjnodplnmm/';

function validateHostArguments(args) {
  if (!Array.isArray(args) || args.length < 1 || args.length > 2) {
    return Object.freeze({ ok: false, code: 'NATIVE_HOST_ARGUMENTS_INVALID' });
  }
  if (args[0] !== EXPECTED_EXTENSION_ORIGIN) {
    return Object.freeze({ ok: false, code: 'NATIVE_HOST_ORIGIN_REJECTED' });
  }

  let parentWindow = null;
  if (args.length === 2) {
    const match = /^--parent-window=(0|[1-9][0-9]{0,15})$/.exec(args[1]);
    if (!match) return Object.freeze({ ok: false, code: 'NATIVE_HOST_ARGUMENTS_INVALID' });
    parentWindow = match[1];
  }
  return Object.freeze({ ok: true, parentWindow });
}

module.exports = { EXPECTED_EXTENSION_ORIGIN, validateHostArguments };
