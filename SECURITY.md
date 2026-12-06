# Security Policy

## Public repository warning

This repository is public. Anyone can read its source, Issues, pull requests, and committed files. Never post private project information, personal data, customer data, proprietary source, passwords, API keys, access tokens, private keys, or confidential attachments here.

## NVIDIA credential

Store the NVIDIA Build API key only in GitHub Actions repository secrets under `NVIDIA_API_KEY`. Never place it in source files, Issues, PR comments, workflow inputs, artifacts, or logs. Rotate any credential that has been pasted into chat or committed to Git.

## Workflow authorization

Before enabling autonomous workflows in this public repository:

1. Enforce the repository-owner allowlist at the GitHub Actions job-level `if` condition, before any runner starts or secrets are injected.
2. Keep a second fail-closed authorization check in the Python orchestrator.
3. Limit workflow permissions to the minimum required.
4. Do not run `pull_request_target` against untrusted pull-request code.
5. Do not expose NVIDIA secrets to test jobs or generated code.

## Execution isolation

Generated project code must run only in a separate fresh verification job with no NVIDIA secret and no write-capable GitHub token. Use a read-only checkout, no network, dropped Linux capabilities, resource limits, and bounded job time. This is a reduced-risk container boundary, not a formal gVisor or Firecracker guarantee.

## Production deployment

Production deployment remains disabled until a repository owner configures a trusted deployment adapter, protected environment, least-privilege deployment credentials, and explicit approval requirements. No autonomous job may deploy directly to production.

## Reporting

If a secret is exposed, revoke it immediately, create a replacement, review GitHub audit/workflow logs, and remove it from future history. Deleting a visible file alone does not invalidate a leaked credential.
