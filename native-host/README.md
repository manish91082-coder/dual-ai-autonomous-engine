# Dual AI Studio Native Host

This directory contains the protocol, credential-provider and native-host components for the future v2.4.0 goal-once bridge.

## Native Messaging host runtime

`native-messaging-host.cjs` is the stdio runtime over `native-messaging-protocol.cjs`. It supports fragmented frames, multiple frames per stream, serialized response ordering, replay checks and bounded frame parsing.

At this milestone, `health` deliberately returns both credential readiness booleans as false unless a real readiness adapter is injected. `review_mission` returns `REVIEW_BLOCKED` until a Codex adapter is implemented. This is intentional fail-closed behavior; no placeholder PASS or model inference is used.

Run runtime tests with `node --test native-host/tests/native-messaging-host.test.cjs`. This JavaScript module is not yet a Windows native executable or installed Chrome host. The Windows executable/launcher, manifest, current-user registry installer and Codex WSL adapter remain separate implementation steps.

## Security boundaries

- Protocol accepts only fixed actions, bounded frames, request freshness and replay protection.
- No secret values, arbitrary commands, shell fragments, file paths or free-form prompts cross Native Messaging.
- The live v2.3.0 extension is not modified by these source-only Native Host libraries.
