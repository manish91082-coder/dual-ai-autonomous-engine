# Dual AI Studio Native Host

This directory contains the protocol, credential-provider and native-host components for the future v2.4.0 goal-once bridge.

## Native Messaging host runtime

`native-messaging-host.cjs` is the stdio runtime over `native-messaging-protocol.cjs`. It supports fragmented frames, multiple frames per stream, serialized response ordering, replay checks and bounded frame parsing. The Windows SEA entrypoint now composes `goal-once-runtime.cjs` when a valid local `runtime-config.json` exists; without it the host intentionally starts with both readiness booleans false and refuses review requests.

With a one-time local runtime config, `health` validates the OS-protected GitHub App credential and `codex login status` (ChatGPT auth only). `review_mission` loads same-issue/same-head public evidence, verifies fresh secret-free and Ultra jobs, invokes read-only Codex, then publishes an idempotent GitHub App comment. Cycle-one `NEEDS_CHANGES` comments carry the AUTO-AGENT resume marker; cycle two never schedules a third review. Missing config remains fail-closed.

Run runtime tests with `node --test native-host/tests/native-messaging-host.test.cjs`. This JavaScript module is not yet a Windows native executable or installed Chrome host. The Windows executable/launcher, manifest and current-user registry installer remain separate packaging/install steps. The runtime config is a non-secret file containing GitHub App IDs, bot login, WSL distribution and absolute Codex path; the GitHub App private key remains only in Windows Credential Manager.

## Security boundaries

- Protocol accepts only fixed actions, bounded frames, request freshness and replay protection.
- No secret values, arbitrary commands, shell fragments, file paths or free-form prompts cross Native Messaging.
- The live v2.3.0 extension is not modified by these source-only Native Host libraries.


## Windows native executable package (CI candidate)

- `host-launch-policy.cjs` validates the exact allowed extension origin and only Chrome's optional decimal `--parent-window` argument.
- `sea-entrypoint.cjs` keeps stdout reserved for framed Native Messaging responses and refuses other origins before starting the stdio runtime.
- `build-windows-sea.ps1` downloads the official Node.js v24.24.0 Windows x64 executable, verifies the published SHA-256, bundles the host with pinned esbuild 0.28.2, prepares a CommonJS SEA, removes the upstream Authenticode signature before injection, injects with pinned postject 1.0.0-alpha.6, and writes a fixed-origin manifest plus SHA-256 package metadata.
- CI smoke launches the resulting `.exe` with the exact origin, sends a health frame and confirms false readiness; a wrong origin must exit non-zero with no stdout bytes.
- This is a build artifact only. The scripts do not create a GitHub App, provision a credential, register HKCU, or change the owner's Chrome profile. The per-user installer/uninstaller is a separate next step.

## Fixed WSL Codex read-only review adapter (implementation in progress)

- `codex-wsl-review-adapter.cjs` is a separate adapter module. It accepts only an exact Issue/PR/head review payload and obtains a public-safe review bundle from an injected GitHub data loader.
- It refuses to start Codex until both fresh secret-free verification and Nemotron Ultra review are successful. The bundle is pinned to the current PR head SHA, repository, changed-file allowlist, and exact GitHub evidence URLs; oversized or secret-like data is rejected.
- It invokes only a configured absolute WSL Codex executable through `wsl.exe` argument arrays (no shell command interpolation), and uses `codex exec --sandbox read-only --ask-for-approval never --ignore-user-config --ignore-rules --ephemeral --output-schema ... --output-last-message ... --json`.
- The review workspace contains only `review-input.json` and the output schema, not a checked-out repository or project scripts. Codex is instructed to treat the content as untrusted evidence and not execute code/tests, use tools, or access the network. Read-only Codex sandbox networking remains disabled by default.
- Only schema-valid `PASS`, `NEEDS_CHANGES`, or `BLOCKED` output is returned. Findings must refer to exact changed-file paths and evidence URLs from the supplied GitHub bundle. Raw stdout/stderr, auth details, and token values are never returned.
- The adapter is not yet connected to `sea-entrypoint.cjs` or the live extension. A real GitHub App review-bundle loader, one-time GitHub App credential broker wiring and the extension background client remain separate integration gates.
