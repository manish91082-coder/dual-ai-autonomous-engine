# Dual AI Studio Chrome extension source package

This directory preserves the owner-supplied public v2.2.5 source package as an immutable ZIP archive represented by 29 ordered Base64 text shards. This is a transport adaptation for the GitHub repository content API, which accepts text blobs. The validator reconstructs the exact original ZIP bytes and checks the pinned SHA-256 before inspecting any source file.

## Provenance and installation safety

The supplied ZIP is retained byte-for-byte after reconstruction. The existing Chrome installation may have a different loaded folder, extension identity, or local workspace/history state. This repository copy is a source baseline, not a verified copy of the currently loaded extension. Do not remove/reinstall or overwrite an existing installation until its extension ID, storage keys and history are backed up and compatibility is established.

## Validation

Run from the repository root:

```sh
node extension/validate-package.mjs
```

The validator reconstructs and hashes the archive, checks ZIP integrity and inventory, Manifest V3/version, service-worker presence, local workspace references, approved permission/host-permission baseline, JavaScript syntax, and known credential patterns. It does not test the live Chrome profile, network authentication, NVIDIA inference, GitHub mission submission, or end-to-end behavior.

## Security boundary

- The archive is a public source package and must remain free of actual credentials.
- A user's GitHub fine-grained PAT is stored by the extension in `chrome.storage.local`; treat the browser profile as credential-bearing and scope the token to this repository with Metadata read and Issues read/write only.
- NVIDIA keys are held in `chrome.storage.session` by this source version. GitHub Actions has a separate repository secret for the autonomous runner.
- Autonomous mission submission sends a bounded goal and selected text context to a GitHub Issue. For this public repository, submit public-safe content only and require explicit consent.
- Do not add an OpenAI API key, paid fallback, unattended ChatGPT worker, auto-merge, or automatic production deployment.

## Known documentation drift

The supplied `README-HI.md` and `SECURITY.md` headings identify v2.2.1, while `manifest.json`, `CHANGELOG.md`, and `UPDATE-NOTES-HI.md` identify v2.2.5. The source archive is intentionally unchanged in this provenance PR. Align those headings in a separate reviewed source-maintenance change after this baseline is accepted.
