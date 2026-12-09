'use strict';

const { validateHostArguments } = require('./host-launch-policy.cjs');
const { createProductionNativeHost } = require('./goal-once-runtime.cjs');

const validation = validateHostArguments(process.argv.slice(2));
if (!validation.ok) {
  // stdout is reserved for framed Native Messaging protocol responses.
  process.stderr.write(validation.code + '\n');
  process.stdin.destroy();
  process.exitCode = 77;
} else {
  const instance = createProductionNativeHost();
  instance.host.done.catch(() => {
    process.exitCode = 1;
  });
}
