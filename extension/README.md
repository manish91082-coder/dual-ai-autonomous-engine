# Dual AI Studio Chrome extension: source, releases and safe update

This directory preserves the immutable owner-supplied v2.2.5 source archive and builds later editable versions through reproducible, hash-pinned patch layers. The Chrome Manifest V3 extension is the **primary user-facing cockpit** for Dual AI Studio.

The archive, generated source and CI inspection artifacts are not a Chrome Web Store release and do not silently update an existing unpacked extension.

## Source provenance

The original source is preserved as 29 ordered Base64 shards under:

- extension/source-v2.2.5-public.zip.b64/
- Metadata and expected hash: extension/package-manifest.json

Pinned v2.2.5 archive SHA-256:

`88a94d917b25066b50f58b83e555c797415a39346deb6352ac67c974d418a533`

The manifest records 14 ZIP entries, 13 regular files, 151,007 expanded bytes and source root Dual-AI-Studio-v2.2.5-PUBLIC/. Keep this archive immutable; do not replace or re-shard it during later release work.

## Reconstruct and validate source locally

From the repository root, use Node.js 24 and the platform tools required by the materializers (unzip and patch):

```sh
node extension/validate-package.mjs
node extension/materialize-v2.2.6.mjs
node extension/validate-v2.2.6.mjs
node extension/materialize-v2.3.0.mjs
node extension/validate-v2.3.0.mjs
```

The materializers refuse to overwrite an existing output directory. They create ignored working trees:

- extension/v2.2.6-working/
- extension/v2.3.0-working/

The v2.3.0 materializer reconstructs the original v2.2.5 archive and applies the hash-pinned v2.2.6 base patch, v2.2.6 persistence overlay, v2.3.0 control-channel overlay and v2.3.0 privacy overlay.

## Obtain the CI inspection packages

The workflow .github/workflows/extension-source-validation.yml:

- Runs for a pull request that changes extension/**.
- Can also be started manually from GitHub **Actions → Dual AI Studio extension source validation → Run workflow** on main.
- Verifies immutable v2.2.5 provenance.
- Reconstructs and validates v2.2.6 and v2.3.0 source.
- Uploads two ZIP artifacts for 30 days:
  - dual-ai-studio-v2.2.6-unpacked-inspection
  - dual-ai-studio-v2.3.0-unpacked-inspection

To obtain an artifact, open the successful workflow run and download the artifact with the matching version name from its Artifacts section. Extract it into a review/inspection directory first. Inspect the manifest version, permissions, host permissions, source files and workflow summary before considering any installation.

CI artifacts are reproducible inspection packages. They are not an automatic extension update and do not prove compatibility with the user's live Chrome profile.

## Release layers

- **v2.2.5:** immutable owner-supplied public source baseline.
- **v2.2.6:** stream EOF handling, stream cancellation, request deadlines, paginated mission status and ordered workspace snapshot persistence.
- **v2.3.0:** optional GitHub control channel, bounded owner commands and explicit public SYNC_STATUS disclosure.

The v2.3.0 control channel is **OFF by default**. It must remain disabled until the user explicitly opts in and accepts the disclosure that selected mission metadata and acknowledgements are public comments in this public repository.

When enabled, the control channel:
- Sends a bounded heartbeat no more often than every six hours; manual Sync Now remains available.
- Includes only approved schema/timestamp, extension version/ID, operating-system family and boolean connection-presence fields.
- Polls owner-authored PING, CHECK_UPDATE and SYNC_STATUS requests from Issue #13.
- Reads release metadata for CHECK_UPDATE only. It cannot install, overwrite or reload extension files.

Never send prompts, conversation text, ChatGPT tab URLs/titles, browsing history, local paths, attachments, tokens or credentials through the heartbeat, issue comments or logs. Never execute code from comments.

## Windows unpacked-extension update boundary

This project uses an unpacked developer-mode extension. There is no Chrome Web Store update channel or enterprise managed update URL configured.

Owner-supplied Chrome screenshots dated 2026-12-08, together with fresh GitHub Issue #13 heartbeat #7510123336, confirm the existing unpacked extension is **Dual AI Studio v2.3.0**, enabled under the same ID `bblogjmaoligcidaldejplhjnodplnmm`, using the previously recorded Loaded from folder. The reconnect UI showed NVIDIA **3/3 model checks PASS · HTTP 200**, the canonical GitHub repository Connected, optional heartbeat/command inbox enabled in the owner profile, and the exact `dual ai studio 5` ChatGPT Go tab Connected with Composer detected. The existing workspace list/selected workspace reappeared and Project Context showed 13 messages. The heartbeat confirms v2.3.0/Windows plus GitHub/NVIDIA/ChatGPT-tab presence booleans. This is screenshot/heartbeat evidence of reconnection, not proof of imported conversation history, response insertion, user-controlled send/reply import, service-worker behavior throughout a full session, or complete browser-to-Draft-PR E2E. A workspace backup/hash report has not been independently audited. The package manifest intentionally remains `live_chrome_verified=false` until all product acceptance checks pass. Do not ask the owner to reinstall, rotate credentials or reload/update this working extension without a new, justified requirement.

### Required owner-controlled update sequence

1. In chrome://extensions, record the current extension ID, version, enabled state and exact Loaded from directory.
2. Open chrome://version and identify the active Chrome profile. Close Chrome fully before making a cold backup.
3. Back up the complete current unpacked extension folder and the relevant Chrome profile data that holds the extension's local storage and IndexedDB/workspace state. Keep the backup outside the repository and do not upload it to GitHub.
4. Download and inspect the approved v2.3.0 CI artifact. Verify the manifest is Manifest V3, version 2.3.0, and has no unexpected key or update_url. Check the permission/host allowlists and successful CI workflow summary.
5. Copy the approved package into the **same Loaded from directory**. Do not use Load unpacked on a different folder when preserving the current extension identity is required.
6. Re-open Chrome, use Reload in chrome://extensions, and immediately verify the extension ID, version, service-worker errors, connection state and workspace/history. If the ID changes, the service worker errors, or workspace data is missing, stop and restore the backup.
7. Legacy v2.3.0 only: the optional direct-NVIDIA browser key is held in chrome.storage.session and may be cleared by browser restart/reload. This key is NOT required for autonomous Nemotron missions, which use the existing GitHub Actions NVIDIA_API_KEY repository secret. Do not re-enter it just to run an autonomous mission. If using the optional legacy NVIDIA-only UI, it may require re-provisioning after restart; the v2.4.0 goal is to move any retained local key to the OS credential broker.
8. Keep the GitHub control channel OFF unless the user separately opts in after reviewing the public-data disclosure.

Do not uninstall/reinstall, change the Loaded from folder, overwrite the installation before a backup, or claim the update succeeded based only on CI. A GitHub release or artifact cannot silently replace a Windows unpacked extension folder.

## Credential and storage rules

- Do not create or commit a secrets.txt file.
- The GitHub fine-grained PAT is local Chrome-profile data and must remain scoped to this repository with only the required Metadata read and Issues read/write permissions.
- The browser's NVIDIA key is separate from the server-side GitHub Actions NVIDIA_API_KEY. The Actions secret is write-only from repository/API reads and must never be copied into the extension.
- No OpenAI API key, paid fallback or unattended ChatGPT worker is used by the current architecture.

## ChatGPT connection signals and bridge contract

Dual AI Studio distinguishes three different connection states:

1. **ChatGPT tab detected:** the background worker can see a ChatGPT tab. This is only tab presence. The opt-in GitHub heartbeat reports this as the boolean `chatgpt_tab_detected`; it does not inspect page content or prove the bridge is working.
2. **Bridge status checked:** when the user chooses **Connect selected tab**, the extension injects the visible-page `chatgpt-bridge.js` on demand and sends `DUAL_AI_CHECK_STATUS`. The bridge reports `composerReady` and `signedInLikely`. The workspace displays `connected · visible tab` only when a visible composer exists and no login/sign-up control is detected. This is a DOM-based sign-in heuristic, not proof of an authenticated API session.
3. **Live browser E2E:** requires separate confirmation that the intended signed-in conversation is selected, the bridge handshake succeeds, visible-history import works for rendered messages, response insertion works, and the user remains in control of pressing Send. No hidden server-side history is accessed and no message is auto-sent.

The clean-runner validator executes `tests/chatgpt-bridge-contract.test.cjs` against the **actual freshly materialized** `chatgpt-bridge.js`, loaded in an isolated Node VM with a mocked Chrome message listener and minimal DOM. The current bridge contract suite has **14 tests** and covers:

- `DUAL_AI_CHECK_STATUS`: visible composer, login CTA, missing/hidden composer and malformed/irrelevant envelopes.
- `DUAL_AI_IMPORT_HISTORY`: document order, whitespace normalization, structural-ID deduplication, current content-search-unit role markers, an 80-message return cap with truthful `totalVisible`, and empty-history fail-closed behavior.
- `DUAL_AI_IMPORT_LAST`: latest visible assistant message, even when a later user message is present; no-assistant fail-closed behavior.
- `DUAL_AI_FILL_PROMPT`: textarea insertion, focus and input event, no Send click, and missing-composer fail-closed behavior.

Tests use Node built-ins only and make no network requests. The merged main-push source-validation run [#48051973832](https://github.com/manish91082-coder/dual-ai-autonomous-engine/actions/runs/48051973832) passed all 14 bridge tests against the materialized v2.3.0 source, plus v2.2.6 16/16 and v2.3.0 32/32 suites.

These are synthetic source-contract tests. They do **not** prove the owner's live Chrome tab, active composer, ChatGPT sign-in state, visible-history import or current browser E2E. Keep `live_chrome_verified=false` until those owner-session checks and a complete browser-to-Draft-PR mission pass.

## Workspace title behavior in v2.3.0

- The current v2.3.0 UI has no workspace-title rename control. The topbar `threadTitle` is a display-only element; the sidebar `thread-item` only opens a workspace.
- A newly created workspace starts as `New workspace`. In `addMessage()`, the first imported/entered user message automatically sets the title to its first 42 characters (and sets the goal only if no Project Context goal is already saved).
- **Project Context → Edit** changes the workspace goal independently of its display title. This is the supported way to set the durable project objective in v2.3.0.
- Do not type a desired workspace label into the message composer and press Run joint task just to rename it; that submits a real task to the selected model mode.
- For a clean Product E2E workspace, keep the current default title temporarily, save the correct Project Context goal, and import the intended ChatGPT history only when this workspace is active. The first imported user message may become the display title automatically. A manual rename control is a future UX enhancement, not an existing v2.3.0 capability.

## Credential persistence requirement (goal-once, no repeated setup)

**Never ask the owner to re-enter a key/token for each mission or normal restart.** The initial v2.4.0 bootstrap must provision/validate credentials once and then reuse/refresh them automatically.

- Existing v2.3.0 GitHub PAT remains in local Chrome-profile data during migration. Do not reset it or prompt for it on routine startup.
- Target v2.4.0+: a repo-only GitHub App is installed once; its private key is held in Windows Credential Manager by the Native Messaging host. The host mints/cache/renews one-hour installation access tokens. The extension receives only a short-lived scoped token in memory when required; no repeated PAT entry.
- Existing GitHub App installation tokens automatically expire after one hour; Native host must renew them silently/on demand. The private key does not expire automatically and is rotated/revoked only on compromise, owner request or planned security rotation.
- All autonomous Nemotron calls use the already-configured GitHub Actions NVIDIA_API_KEY secret. This one repository secret is injected for eligible jobs; do not ask for the key in the extension on every run.
- Existing v2.3.0 direct-NVIDIA browser key is stored in chrome.storage.session and can be cleared by restart/reload. It is a legacy manual feature and must not gate Autonomous missions. If direct local calls are retained in v2.4.0, migrate the key to an OS-protected broker and never return the raw key through Native Messaging.
- Codex CLI signs in once through the ChatGPT Go account and caches its auth locally. Prefer an OS credential store/keyring; the CLI refreshes ChatGPT session tokens automatically during use. If explicitly logged out/revoked, pause once for re-auth; otherwise no repeat login.
- A readiness panel reports only booleans/timestamps (GITHUB_AUTH_READY, NVIDIA_ACTIONS_SECRET_PRESENT, CODEX_AUTH_READY). No token, private key, auth JSON or secret value is displayed or logged.
- Credential setup and canonical Project Rules/Goal are one-time. Each new mission inherits policy and rules from GitHub Issue contract + Master Continuity automatically.
- If an actual credential is revoked, lost, compromised or access is removed, pause safely and request one repair. Never silently broaden permissions, retry forever or fall back to paid API.

## Goal-once automation path (planned; implementation tracked by [Issue #37](https://github.com/manish91082-coder/dual-ai-autonomous-engine/issues/37))

The v2.3.0 release is **not yet fully unattended**. Its current ChatGPT bridge supports visible-tab connection, `FILL_PROMPT`, `IMPORT_HISTORY` and `IMPORT_LAST` as explicit interactive controls. It does not silently press ChatGPT Send or import replies. Those controls remain a legacy/manual interactive path and must not be misrepresented as goal-once automation.

The target is one goal submission in Autonomous mode, followed by:
1. GitHub Issue/contract creation.
2. Bounded Nemotron build in GitHub Actions.
3. Fresh secret-free verification and existing Nemotron Ultra review.
4. Automatic read-only Codex CLI review using the user's ChatGPT Go plan, invoked locally through a Chrome Native Messaging host.
5. Sanitized Codex result posted to GitHub by the extension background using the existing trusted local GitHub token.
6. Eligible structured feedback triggers the existing bounded AUTO-AGENT resume path.
7. Extension displays final status, findings and Draft PR without web-chat Send/import clicks.

One-time bootstrap is required: install the native host/manifest, add `nativeMessaging` permission in a reviewed extension update, install Codex CLI in WSL, and sign in once with the ChatGPT Go account. Keep Codex auth local; never copy it into GitHub. The native host must expose only a fixed, read-only review action with strict schema/size/time limits. It must not receive the GitHub PAT or NVIDIA key.

This is not Codex Cloud: Go includes Codex CLI but not Codex Cloud. Local Codex review requires the PC, internet and Chrome to be running; GitHub/Nemotron jobs may wait for the local reviewer when the device is offline. Codex plan usage limits apply; no API-key fallback.

Do not register a self-hosted runner to this public repository and do not use ChatGPT-managed Codex credentials inside public-repository CI. The existing v2.3.0 manual bridge remains available as a fallback/diagnostic mode until the automated Native Messaging path is implemented and proven.
## Legacy interactive bridge diagnostic (not the target autonomous path)

The following steps are for troubleshooting the existing v2.3.0 ChatGPT web bridge only. They are not required for the goal-once automation acceptance being implemented under Issue #37.

## Post-restart ChatGPT bridge acceptance

After an ordinary laptop/Chrome restart, preserve the existing unpacked extension and Chrome profile. Do not reinstall, change the Loaded-from folder, rotate credentials, or reload the extension merely to refresh a ChatGPT tab.

Before importing anything, confirm the **active workspace** in the left sidebar and the **selected ChatGPT conversation** in Settings. Both are independent selections. History and latest-reply imports are appended to the active local workspace (the current implementation calls addMessage on activeThread); they do not create a separate workspace automatically. If the active workspace is for another goal, click **New workspace**, then use **Project Context → Edit** to set the Dual AI Studio product goal before importing. Never mix the Dual AI Studio conversation into a different project workspace by accident.

1. Open the existing **Dual AI Studio** workspace tab.
2. Open Settings → **ChatGPT Go**. Use **Refresh tabs**.
3. In **ChatGPT conversation tab**, explicitly choose the intended conversation (currently the owner has a tab titled `dual ai studio 6`). Confirm the displayed `Selected:` title/URL identifies that exact conversation.
4. Choose **Connect selected tab**. After success, record the selected title and diagnostics. The legacy `roles` count may be zero while newer `turn-key` / `content-search` markers exist; do not infer history success from these counts. A successful bridge status should display `connected · visible tab` and `Composer detected`. A tab appearing in the selector alone is only tab discovery.
5. Choose **Import visible history**. Record `totalVisible`, imported count, selected conversation identity and visible user/assistant counts. The bridge reads only currently rendered DOM messages, capped to the latest 80; it does not access hidden/server-side history.
6. After a fresh ChatGPT answer exists, choose **Import latest reply** and confirm it appears in the workspace.
7. To hand a workspace/Nemotron response to ChatGPT, choose **Send this to ChatGPT**. Confirm the expected prompt is inserted in the selected conversation. The owner must review and press Send manually; the extension bridge never clicks Send.
8. After ChatGPT replies, choose **Import latest reply** and verify the response appears in the same workspace. Navigate/reopen the workspace normally and verify persistence.

Record the observed results and screenshot evidence in PRODUCT Issue #9. Do not set `live_chrome_verified=true` merely because the composer is detected or the offline 14-test suite passes. Full acceptance also requires one fresh browser-originated mission, secret-free verification, independent review, Draft PR, ChatGPT Go critique/controlled feedback and extension-visible completion evidence.

## Validation boundaries

The clean-runner source validation proves deterministic source reconstruction, manifest and permission checks, JavaScript syntax, local workspace asset references, credential-pattern scans and the version-specific regression tests.

It does **not** prove:
- The user's current Chrome folder, ID or version.
- Preservation of the user's IndexedDB/workspace during an in-place update.
- Live ChatGPT tab discovery, bridge/composer behavior or history/context handoff.
- Authenticated live NVIDIA inference through the browser.
- A completed Chrome → GitHub mission → Nemotron → independent review → ChatGPT Go feedback E2E.

Those remain acceptance criteria under [Issue #9](https://github.com/manish91082-coder/dual-ai-autonomous-engine/issues/9). Do not change live_chrome_verified to true until the owner-controlled browser checks pass with recorded evidence.
