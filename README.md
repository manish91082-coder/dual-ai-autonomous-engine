# AUTO-AGENT — Nemotron-first autonomous engineering

This repository is the public source and workflow scaffold for a bounded autonomous engineering system.

## Operating model

- NVIDIA Nemotron is the autonomous planning, implementation, and independent-review engine.
- ChatGPT Go is a visible, manual reviewer only. No OpenAI API calls or unattended ChatGPT web automation are used.
- A mission is submitted once as a GitHub Issue with the `[AUTO-ENG]` prefix.
- The workflow runs bounded plan → patch → isolated verification → independent review → continue/stop cycles.
- Successful missions produce a draft pull request. No automatic merge or production deployment is allowed.
- Production deployment remains a separate, manually dispatched workflow with explicit confirmation and repository-owner-controlled environment protection.

## Public repository and GitHub Actions

This repository is public. Standard GitHub-hosted runners used by public repositories are free of per-minute compute charges. This does **not** mean unlimited execution without restrictions: GitHub still applies workflow-duration, job-matrix, event-rate, concurrency, queue, API, storage, and abuse-prevention limits. NVIDIA's hosted Free Prototype endpoints also have their own rate limits and availability constraints.

Because this repository is public, source code, Issues, PRs, workflow metadata, and committed task context are visible to everyone. Do not put private project source, personal data, customer data, passwords, API keys, tokens, or confidential files in this repository or in public Issues.

## Secrets

Never commit secrets to Git. Configure the NVIDIA Build key as the repository Actions secret:

- `NVIDIA_API_KEY`

The workflow should expose this secret only to allowlisted owner-triggered jobs. The workflow must check the GitHub actor/issue author in its job-level condition before a runner is started; a Python-level check alone is not an adequate public-repository gate.

No OpenAI API key is used. ChatGPT Go review is manual through the user's signed-in ChatGPT session.

## Models

- Triage: `nvidia/nemotron-3.5-lightning-30b-a3b`
- Implementation: `nvidia/nemotron-3.5-super-vl-120b-a12b`
- Independent review: `nvidia/nemotron-3-ultra-550b-a55b`

All use the NVIDIA Build API base URL `https://integrate.api.nvidia.com/v1` and one appropriately authorized NVIDIA Build API key, subject to endpoint-specific availability and limits.

## Safety contract

- Maximum iterations and model-call budgets are enforced.
- Generated project code is not executed in a job that has the NVIDIA secret.
- Verification runs in a separate fresh runner with no NVIDIA secret and no write token.
- The agent cannot modify its own trusted orchestration, workflow, or policy files.
- Pull requests are drafts and require human review.
- Production deployment requires a separately protected environment and explicit human approval.
- When quotas, time budgets, or external service limits are reached, the mission pauses rather than enabling paid fallback.

## Current repository status

The repository has been created and this README documents the intended operating contract. The engine, workflow files, security gates, and tests must be committed and validated before the autonomous runner can be considered deployed.

## Setup

See `SETUP-HINDI.md` after the engine scaffold has been added.