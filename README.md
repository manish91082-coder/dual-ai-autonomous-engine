# AUTO-AGENT — Dual-AI collaborative engineering (Nemotron-first execution)

A bounded, GitHub-hosted autonomous engineering workflow. It is designed for a browser-first operator and does not require a local Python, Docker, Node, or model runtime on the laptop.

## Operating model

- NVIDIA Nemotron is the autonomous planning, implementation, and independent-review engine in GitHub Actions.
- ChatGPT in the active session is the interactive architecture/specification partner and second reviewer. Through the connected GitHub actions, it can inspect, draft, edit, and review repository artifacts during active turns. It is not a continuous/background worker. No OpenAI API calls or ChatGPT API worker are currently used.
- ChatGPT and NVIDIA Nemotron collaborate through GitHub as the shared coordination plane: Issues, issue comments, branches, commits, and pull requests. Collaboration is staged and sequential, not two agents writing to the same workspace concurrently.
- Submit one GitHub Issue using the **AUTO-ENG Mission** template and the `[AUTO-ENG]` title prefix.
- The workflow performs bounded plan → patch → secret-free isolated verification → independent review → automatic continuation or safe stop.
- On verified completion, the system opens a **draft pull request**. It never auto-merges or deploys to production.
- ChatGPT Go feedback can resume a mission through an owner-authored issue comment beginning with `<!-- AUTO-AGENT-RESUME -->`.

## Current implementation

- Autonomous workflow: `.github/workflows/auto-agent.yml`
- Secret-free validation workflow: `.github/workflows/ci.yml`
- Fail-closed production placeholder: `.github/workflows/production-deploy.yml`
- Protected policy: `.auto-agent/policy.json`
- Trusted runtime bundle: runtime v4x, 12 SHA-256-verified Base64 chunks `.auto-agent/runtime-v4x.part00.b64` through `.auto-agent/runtime-v4x.part11.b64`, full bundle SHA-256 `35c0b3c0ad80f477980ff24801f8d303efaa875fcd7abdd1cdf2f4bb2da96d6e`
- Protected engine safety tests: `engine_tests/test_engine_helpers.py`
- Mission form: `.github/ISSUE_TEMPLATE/auto-eng.md`

### Last validation

GitHub Actions run **#47665418734** completed successfully:
- Runtime bundle reconstructed and SHA-256 checksum verified.
- Trusted engine compiled.
- **30/30 trusted engine tests passed**.
- Credential/secret-pattern scan passed.

This validates the bundle, engine safety tests, and CI workflow. It does **not** by itself prove a completed autonomous mission.

### First live mission (Mission #1)

GitHub Actions run **#47665475448**: Nemotron implementation succeeded on iteration 4.
- Secret-free verification passed.
- Mission path allowlist passed.
- Secret scan passed.
- Independent Nemotron Ultra review marked all four criteria verified with no critical findings.
- Result: draft pull request **#2** opened and unmerged: https://github.com/manish91082-coder/dual-ai-autonomous-engine/pull/2

Draft PR #2 remains open and unmerged. The first automatic PR-creation attempt returned HTTP 403 because GitHub Actions was not allowed to create PRs; PR #2 was then created through authorized GitHub tooling. The owner enabled the repository-level Actions permission. Mission #2 verified the change: GitHub Actions run **#47670025391** completed successfully, its secret-free verification and independent Nemotron Ultra review passed, and `github-actions[bot]` automatically created Draft PR **#4**. PR #4 is open and unmerged: https://github.com/manish91082-coder/dual-ai-autonomous-engine/pull/4. This is the first confirmed automatic Draft PR handoff after the permission change. Neither PR #2 nor PR #4 has been merged, and no production deployment occurred.

## Public repository and GitHub Actions

This repository is public. Standard GitHub-hosted runners used by public repositories have no per-minute compute charge, but GitHub still applies job duration, concurrency, event/API, storage, abuse-prevention, and platform limits. NVIDIA Free Prototype endpoints have their own rate limits and availability constraints. Free runner compute does not mean unlimited AI inference.

Everything committed here—including source code, Issues, PRs, workflow metadata, and task context—is visible to everyone. Do not put private project source, personal data, customer data, passwords, API keys, tokens, or confidential files in this repository or in public Issues.

## Secrets

Never commit secrets to Git. Configure the rotated NVIDIA Build key as the repository Actions secret:

- `NVIDIA_API_KEY`

A key was previously uploaded in a chat attachment. Treat that older credential as compromised and revoke it if this has not already been done. Keep only a freshly rotated key in the GitHub Actions repository secret. The successful first and second missions prove that Actions had a working NVIDIA secret, but do not prove that the previously exposed key was revoked. Verify that separately. Never upload the replacement to ChatGPT or place it in a public Issue.

The workflow exposes the key only to the owner-gated Nemotron build/review jobs. The secret-free verification job receives no NVIDIA key and no write-capable GitHub token.

No OpenAI API key is used. ChatGPT participates interactively through the user's signed-in session and connected GitHub actions; it does not run as a continuously active GitHub Actions worker.

## Model routing

- Triage and acceptance-criteria definition: `nvidia/nemotron-3.5-lightning-30b-a3b`
- Implementation: `nvidia/nemotron-3.5-super-vl-120b-a12b`
- Independent review: `nvidia/nemotron-3-ultra-550b-a55b`

All use `https://integrate.api.nvidia.com/v1` and one NVIDIA Build API key, subject to each endpoint's availability and limits.

## Safety contract

- Maximum 8 iterations and 18 model calls per mission.
- Patch size and file count are bounded.
- The model cannot modify `.github/`, `engine/`, `engine_tests/`, `.auto-agent/`, or security policy files.
- Generated project code is never executed in a job that has the NVIDIA secret.
- Verification runs on a separate fresh runner, with no NVIDIA key, no write-capable token, read-only source mount, and network-disabled test containers.
- Workflow job-level owner checks run before secrets are injected. Python-level allowlisting is a second gate.
- Draft pull requests require human review.
- Production deployment remains disabled until a trusted deployment adapter and protected GitHub Environment with required reviewers are configured.
- If quotas, time budgets, endpoint limits, or safety checks fail, the mission pauses. No paid model fallback is configured.

## Start a mission

1. Confirm `NVIDIA_API_KEY` is a currently valid, freshly rotated GitHub Actions secret, and revoke any older key exposed through chat if that has not already been done.
2. Open Issues → New issue → **AUTO-ENG Mission**.
3. Use a clear goal, context, and testable acceptance criteria in the JSON contract.
4. Keep all submitted context public-safe.
5. Submit the issue. The owner-gated workflow starts automatically.
6. Follow status comments and the generated draft PR. Use an owner-authored issue comment beginning with `<!-- AUTO-AGENT-RESUME -->` to provide ChatGPT Go review feedback and resume.

See `ACTIONS-SETUP.md`, `SECURITY.md`, and `PUBLIC-REPO-NOTES.md`.
