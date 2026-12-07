# Dual AI Studio Chrome extension source and runtime releases

This directory preserves the exact v2.2.5 source archive and builds later editable versions as reproducible, hash-pinned patch layers. The original archive remains immutable.

## Reconstruct and validate the editable extension

Run from the repository root:

```sh
node extension/materialize-v2.2.6.mjs
node extension/validate-v2.2.6.mjs
node extension/materialize-v2.3.0.mjs
node extension/validate-v2.3.0.mjs
```

- v2.2.5 is the owner-supplied public package preserved in the source archive shards.
- v2.2.6 applies the stream-lifecycle and snapshot-persistence fixes.
- v2.3.0 applies the separately hash-pinned GitHub control-channel feature to that verified base.
- A final hash-pinned v2.3.0 privacy overlay makes the public SYNC_STATUS acknowledgement fields explicit in the Settings disclosure and adds a regression test.
- Working trees are ignored and generated under `extension/v2.2.6-working/` and `extension/v2.3.0-working/`. Materializers refuse to overwrite an existing output directory.

## v2.3.0 GitHub control channel

The optional control channel is **OFF by default**. The user must explicitly enable it in Settings and confirm that limited metadata will be written to a public GitHub issue (#13) in this public repository. The confirmation explicitly states that SYNC_STATUS acknowledgements are public comments and disclose the selected mission Issue number, state, URL, status-record-found flag and last-updated timestamp.

When enabled:
- Extension health heartbeat runs at most every six hours, with a manual Sync Now action.
- Heartbeat includes only schema/timestamp, extension version/ID, operating-system family and boolean connection-presence fields.
- Owner-authored, bounded commands are polled from Issue #13: PING, CHECK_UPDATE and SYNC_STATUS.
- Commands are restricted to the canonical issue, the owner login and immutable owner account ID; IDs are de-duplicated, age-limited and acknowledged safely.
- CHECK_UPDATE reads release metadata only. It does not install, overwrite, reload or replace extension files.
- The assistant reads the public GitHub control plane on active requests and through its separate scheduled GitHub Watch task. This is a pull-based bridge, not a persistent real-time connection.

Never place prompts, conversation text, ChatGPT tab URLs/titles, browsing history, local file paths, attachments, credentials or token values in heartbeat payloads, comments or logs. Never execute arbitrary code from GitHub comments.

## Windows unpacked-extension update boundary

This project is using an unpacked developer-mode extension, not Chrome Web Store distribution or an enterprise managed update URL. A GitHub release cannot silently replace the files in a Windows unpacked extension folder.

The user's inspected installation is:
- Current version: 2.2.5
- Current extension ID: `bblogjmaoligcidaldejplhjnodplnmm`
- Loaded from: `Downloads/Dual-AI-Studio-v2.1.0/Dual-AI-Studio-v2.1.0`

The proposed v2.3.0 manifest intentionally has no `key` and no `update_url`. For an eventual update, first back up the current folder and workspace/IndexedDB data, then copy the approved files into the **same Loaded from directory**, and use Reload in `chrome://extensions`. Do not use Load unpacked on a new folder if preserving the existing ID is required. Do not replace the current installation until a backup and compatibility check are complete.

## Credential and storage rules

- There is no public `secrets.txt`. Do not commit a secrets file.
- GitHub's fine-grained PAT remains in the local Chrome profile, scoped to this repository with Metadata read and Issues read/write only.
- NVIDIA's browser key is held in `chrome.storage.session`; Chrome clears session storage after browser restart or extension update/reload. Keep a local protected copy outside GitHub and re-import it after the approved reload.
- The separate GitHub Actions NVIDIA secret is write-only and is not readable back by the extension.
- No OpenAI API key, paid fallback or unattended ChatGPT worker is used.

## Validation boundary

v2.2.6 is covered by its clean-runner source and 16-test regression gate. v2.3.0 adds the opt-in GitHub control channel, explicit public SYNC_STATUS acknowledgement disclosure and a UI-copy regression test; the independent clean-runner workflow must pass before review (32 regression tests). CI is offline/source validation: it does not prove the user's live Chrome installation, live heartbeat opt-in, authenticated NVIDIA inference, or the complete browser-to-agent-to-review E2E loop. Those remain Issue #9 acceptance criteria.
