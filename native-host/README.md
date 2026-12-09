# Dual AI Studio Native Host

This directory contains the protocol, credential-provider and native-host components for the future v2.4.0 goal-once bridge.

## Native Messaging host runtime

`native-messaging-host.cjs` is the stdio runtime over `native-messaging-protocol.cjs`. It supports fragmented frames, multiple frames per stream, serialized response ordering, replay checks and bounded frame parsing.

At this milestone, `health` deliberately returns both credential readiness booleans as false unless a real readiness adapter is injected. `review_mission` returns `REVIEW_BLOCKED` until a Codex adapter is implemented. This is intentional fail-closed behavior; no placeholder PASS or model inference is used.

Run runtime tests with `node --test native-host/tests/native-messaging-host.test.cjs`. The pinned Windows SEA executable is built and smoke-tested in CI, but the current package is not yet registered on the owner's Chrome profile. The HKCU installer scripts are currently being validated in a dedicated PR.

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

## Per-user Windows installer (PR #45 candidate)

The Windows artifact now includes:
- `dual-ai-studio-native-host.exe`
- `com.dual_ai_studio.native_host.json`
- `build-info.json` and `SHA256SUMS.txt`
- `native-host-installer.psm1`
- `install-native-host.ps1`, `uninstall-native-host.ps1`, and `rollback-native-host.ps1`

The installer design is deliberately per-user and fail-closed:
- Default install root: `%LOCALAPPDATA%\\Programs\\Dual AI Studio\\Native Host`.
- The only production registry location is `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\com.dual_ai_studio.native_host`. It writes the absolute manifest path as the default value; it does not use HKLM or require administrator rights.
- It validates the expected package file set, SHA-256 records, Node build metadata, PE executable header, native-host name, stdio type and the exact existing extension origin before filesystem or registry changes.
- It stages beside the target directory, validates the staged copy, and only then moves it into place. Existing installations are updated only when both the manifest registration and the owner marker/hashes prove they belong to this product.
- Upgrade preserves the previous owned folder and a rollback sidecar. Rollback restores the selected backup and keeps the replaced version as a separate recovery folder.
- Uninstall removes only this product's exact registry default value and its verified owned install directory. It leaves backups, unrelated registry values, GitHub App credentials, Codex login, the existing v2.3.0 PAT and Chrome workspaces untouched.
- Foreign registry values, unowned install directories, reparse points, altered hashes, unknown package files and ownership mismatches stop without overwriting/deleting them.

The Windows CI job runs `tests/windows-native-host-installer.test.ps1` only under a GUID-isolated `HKCU\\Software\\DualAIStudio\\TestRuns\\<guid>` subtree. It does not register the real Chrome host key. The tests cover install, idempotency, update backup, rollback, injected registry failure, foreign registration conflict, unowned folder refusal, checksum tampering and uninstall ownership checks.

**Not yet installed on the owner's machine.** The artifact's `installState` remains `NOT_REGISTERED` until the owner deliberately runs the installer. Do not run the scripts against the live machine from this PR branch. First require merged source, successful Windows CI and an artifact audit.

**Supply-chain note:** the package's SHA-256 file detects corruption and mismatched files, but it is stored inside the same package and is not a publisher signature. For real installation, download only from the named successful GitHub Actions run and verify its repository, commit and artifact ID; independent build provenance/attestation is a later distribution hardening gate.

The installer only registers the host runtime. It does not create a GitHub App, provision its private key, install Codex CLI, sign in to ChatGPT Go, or connect the v2.4.0 extension. Those remain separate Issue #37 milestones.

## Per-user Windows installer candidate (PR #45)

The SEA build now packages the installer module and the three scripts: `install-native-host.ps1`, `uninstall-native-host.ps1` and `rollback-native-host.ps1`.

- Default install root: `%LOCALAPPDATA%\\Programs\\Dual AI Studio\\Native Host`.
- The only production registry location is `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\com.dual_ai_studio.native_host`. Its default value is the full manifest path. No HKLM registration or administrator elevation is used.
- Before writes, the installer checks the exact package file set, SHA-256 records, pinned Node v24.24.0 metadata, PE `MZ` header, native-host name, `stdio` type, relative executable name and exact allowlisted extension origin.
- A foreign registration, unknown directory, reparse point, changed package, unexpected install file or ownership mismatch is rejected without overwriting the existing state.
- Install stages beside the destination, validates the staged copy and then moves it into place. Upgrade preserves the previous owned folder plus a rollback sidecar. Uninstall removes only the owned product directory and its exact registry default value; backups and unrelated registry values are preserved.
- Windows CI runs the installer suite inside a GUID-isolated `HKCU\\Software\\DualAIStudio\\TestRuns\\<guid>` subtree. It never writes the real Chrome host key. Cases include first install, idempotency, update, rollback, failed registry write, foreign registration, unowned folder, checksum tampering and uninstall.

### Install / supply-chain boundary

The build artifact still has `installState=NOT_REGISTERED`. The scripts do not install themselves and have not been run against the owner's machine. Only use a package from the intended successful GitHub Actions run after checking repository, commit and artifact ID. `SHA256SUMS.txt` is stored inside the same package: it detects corruption/mismatched files, but is not a publisher signature. Independent provenance attestation remains a separate hardening item.

This installer only deploys/registers the Native Messaging host. It does not create a GitHub App, store its private key, install Codex CLI, sign in to ChatGPT Go or update the v2.3.0 extension. Those are later Issue #37 milestones.

