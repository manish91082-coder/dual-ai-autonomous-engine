# AUTO-AGENT — Nemotron-first autonomous engineering

A bounded, GitHub-hosted autonomous engineering workflow. It is designed for a browser-first operator and does not require a local Python, Docker, Node, or model runtime on the laptop.

## Operating model

- NVIDIA Nemotron is the autonomous planning, implementation, and independent-review engine.
- ChatGPT Go is a visible, manual reviewer only. No OpenAI API calls or unattended ChatGPT web automation are used.
- Submit one GitHub Issue using the **AUTO-ENG Mission** template and the `[AUTO-ENG]` title prefix.
- The workflow performs bounded plan → patch → secret-free isolated verification → independent review → automatic continuation or safe stop.
- On verified completion, the system opens a **draft pull request**. It never auto-merges or deploys to production.
- ChatGPT Go feedback can resume a mission through an owner-authored issue comment beginning with `<!-- AUTO-AGENT-RESUME -->`.

## Current implementation

- Autonomous workflow: `.github/workflows/auto-agent.yml`
- Secret-free validation workflow: `.github/workflows/ci.yml`
- Fail-closed production placeholder: `.github/workflows/production-deploy.yml`
- Protected policy: `.auto-agent/policy.json`
- Trusted runtime bundle: eight SHA-256-verified Base64 chunks under `.auto-agent/runtime.part*.b64`
- Protected engine safety tests: `engine_tests/test_engine_helpers.py`
- Mission form: `.github/ISSUE_TEMPLATE/auto-eng.md`

### Last validation

GitHub Actions run **47653764417** completed successfully on 6 December 2026:
- Runtime bundle reconstructed and checksum verified.
- Trusted engine compiled.
- **23/23 unit tests passed**.
- Secret-pattern scan passed.

This validates the bundle, engine safety tests and CI workflow. It does **not** prove a live NVIDIA inference call or a completed autonomous mission. Those remain pending a rotated NVIDIA credential and the first mission run.

## Public repository and GitHub Actions

This repository is public. Standard GitHub-hosted runners used by public repositories have no per-minute compute charge, but GitHub still applies job duration, concurrency, event/API, storage, abuse-prevention, and platform limits. NVIDIA Free Prototype endpoints have their own rate limits and availability constraints. Free runner compute does not mean unlimited AI inference.

Everything committed here—including source code, Issues, PRs, workflow metadata, and task context—is visible to everyone. Do not put private project source, personal data, customer data, passwords, API keys, tokens, or confidential files in this repository or in public Issues.

## Secrets

Never commit secrets to Git. Configure the rotated NVIDIA Build key as the repository Actions secret:

- `NVIDIA_API_KEY`

A key was previously uploaded in a chat attachment. Treat that credential as compromised: revoke it and replace the repository secret with a newly generated key before the first live agent run. Do not upload the replacement to ChatGPT or place it in a public Issue.

The workflow exposes the key only to the owner-gated Nemotron build/review jobs. The secret-free verification job receives no NVIDIA key and no write-capable GitHub token.

No OpenAI API key is used. ChatGPT Go review is manual through the user's signed-in ChatGPT session.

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

1. Confirm the repository secret `NVIDIA_API_KEY` contains a newly rotated key.
2. Open Issues → New issue → **AUTO-ENG Mission**.
3. Use a clear goal, context, and testable acceptance criteria in the JSON contract.
4. Keep all submitted context public-safe.
5. Submit the issue. The owner-gated workflow starts automatically.
6. Follow status comments and the generated draft PR. Use an owner-authored issue comment beginning with `<!-- AUTO-AGENT-RESUME -->` to provide ChatGPT Go review feedback and resume.

See `ACTIONS-SETUP.md`, `SECURITY.md`, and `PUBLIC-REPO-NOTES.md`.
