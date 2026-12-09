'use strict';

const { validateHostArguments } = require('./host-launch-policy.cjs');
const { createNativeMessagingHost } = require('./native-messaging-host.cjs');

const validation = validateHostArguments(process.argv.slice(2));
if (!validation.ok) {
  // stdout is reserved for framed Native Messaging protocol responses.
  process.stderr.write(validation.code + '\n');
  process.stdin.destroy();
  process.exitCode = 77;
} else {
  createNativeMessagingHost().done.catch(() => {
    process.exitCode = 1;
  });
}
