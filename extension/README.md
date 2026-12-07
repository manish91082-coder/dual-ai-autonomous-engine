# Dual AI Studio Chrome extension source and runtime hardening

This directory contains two deliberately separated source layers:

1. `source-v2.2.5-public.zip.b64/` preserves the exact owner-supplied v2.2.5 public ZIP. `package-manifest.json` pins its original SHA-256. Do not edit or regenerate these shards during runtime maintenance.
2. `v2.2.6-patch/` contains a compressed, hash-pinned patch from that exact v2.2.5 source to the proposed editable v2.2.6 tree. The base compressed patch is stored as ordered Base64 text shards and verified before application. A separate `v2.2.6-overlay/` adds the later snapshot-persistence recovery fix and its concurrency regression test without rewriting the base PR history.

## Reconstruct the editable source

Run from the repository root:

```sh
node extension/materialize-v2.2.6.mjs
node extension/validate-v2.2.6.mjs
```

The materializer reconstructs and verifies the original v2.2.5 ZIP, verifies the base v2.2.6 patch and the persistence-overlay SHA-256, extracts the original files into the ignored `extension/v2.2.6-working/` directory, and applies the reviewed patch. It refuses to overwrite an existing working directory. Choose a fresh output path as its first argument when needed.

## v2.2.6 changes

The patch hardens SSE EOF framing, UTF-8 chunk handling, NVIDIA stream cancellation on workspace-port disconnect, partial-output persistence and interrupted states, GitHub API deadlines, token redaction, and newest-first AUTO-ENG mission status pagination. It preserves the extension name, Manifest V3 permissions, host allowlist, browser IndexedDB database/schema names and existing Chrome storage key names. The manifest patch version becomes 2.2.6.

## Security and installation boundary

The existing Chrome installation may use a different version, extension ID or loaded folder. This source package does not establish the currently loaded version or identity. Never overwrite, remove or reinstall the current extension until its Chrome extension ID, `Loaded from` path, IndexedDB/workspace history and settings are backed up and compatibility is established. The GitHub PAT remains browser-profile credential material; NVIDIA browser keys are kept in `chrome.storage.session`. Keep the PAT scoped to this single repository with Metadata read and Issues read/write only.

Mission goals and selected context sent to this public repository are visible to the public. Explicit public-sharing consent is required. Never submit confidential or personal content. Do not add an OpenAI API key, paid fallback, unattended ChatGPT worker, auto-send, auto-merge or automatic production deployment.

## Validation boundary

The offline suite covers 16 deterministic regression tests and source/static checks (16/16 PASS). It does **not** establish live Chrome profile behavior, extension identity/history preservation, authenticated NVIDIA inference, GitHub Issue submission, Actions mission execution, Nemotron Ultra review or the complete E2E workflow. Those remain Issue #9 acceptance criteria.
