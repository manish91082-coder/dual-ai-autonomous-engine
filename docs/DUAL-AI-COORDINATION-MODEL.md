# Dual-AI Coordination Model

This document defines the operational collaboration contract between ChatGPT (the interactive ChatGPT Go collaborator) and NVIDIA Nemotron (the autonomous GitHub Actions worker), using GitHub as the shared coordination plane.

## Current roles

### ChatGPT Go — architecture/specification partner and manual reviewer
- Participates through an active, user-signed-in ChatGPT session.
- Defines architecture, mission specifications, acceptance criteria, and implementation strategy.
- Uses the connected GitHub actions to inspect repository files, author or update documentation, create issues, and review commits and draft pull requests during active sessions.
- Independently reviews Nemotron proposals, issue comments, patches, evidence, and draft pull requests.
- Provides feedback or resumes a paused mission through an owner-authored issue comment beginning with `<!-- AUTO-AGENT-RESUME -->`.
- Is **not** a continuously running or unattended background worker, and is not an OpenAI API runtime. No `OPENAI_API_KEY` is configured or used. ChatGPT does not execute jobs outside the active session.

### NVIDIA Nemotron — autonomous GitHub Actions worker
- Runs in GitHub Actions as the planning, implementation, and independent-review (Nemotron Ultra) engine.
- Executes missions triggered by the owner-gated AUTO-ENG workflow after job-level owner authorization and secret injection.
- Writes durable work artifacts: branches, commits, and draft pull requests.
- Is bounded: max iterations, max model calls, bounded patch size/file count, isolated verification with no NVIDIA secret and no write-capable token, no production deployment.

## GitHub as the shared coordination plane

| Artifact | Role |
|---|---|
| GitHub Issue | Mission contract and task ledger; title prefix `[AUTO-ENG]`; JSON acceptance criteria |
| Issue comments | Controlled human/agent feedback and resume events |
| Branches and commits | Durable work artifacts from Nemotron iterations |
| GitHub Actions | Execution and verification substrate |
| Draft pull request | Review and approval handoff to ChatGPT/human and owner |

All repository content is public. Submit only public-safe goals and data. Never post secrets.

## Staged, sequential handoff

Current collaboration is staged and sequential. ChatGPT and Nemotron do not write to the same workspace concurrently:

1. **Issue** — owner submits the mission contract (goal, context, testable acceptance criteria).
2. **Specification** — ChatGPT and owner review and refine the specification in the issue.
3. **NVIDIA execution** — Nemotron plans and implements within iteration and model-call budgets.
4. **Isolated verification** — secret-free verification job runs with no NVIDIA key and no write-capable token; path allowlist and secret scan enforced.
5. **Independent review** — Nemotron Ultra reviews all criteria and reports findings.
6. **Draft PR** — on verified completion, a draft pull request is opened; never auto-merged.
7. **ChatGPT/human review handoff** — ChatGPT reviews the draft PR and issue; owner provides feedback or approves. An owner-authored `<!-- AUTO-AGENT-RESUME -->` comment resumes the mission for the next Nemotron iteration.

## Evidence requirements

Each completed mission must report:
- GitHub Actions run number
- Runtime bundle reconstruction and SHA-256 checksum verification
- Engine compilation and trusted test results (e.g., 30/30)
- Secret-pattern scan result
- Mission path allowlist result
- Independent Nemotron Ultra review result with criteria status and findings
- Draft PR number and merge state (open/unmerged unless approved and merged by the owner)

## Owner approval boundary

- The workflow starts only after job-level owner allowlist checks, before runner allocation and secret injection.
- Python-level allowlisting is a second gate.
- Draft PRs require human review; no auto-merge.
- Production deployment remains disabled until a trusted deployment adapter and protected GitHub Environment with required reviewers are configured.
- No paid model fallback and no autonomous production deployment.

## Public-repository safety

- The repository, Issues, PRs, and task context are public.
- Never commit or post NVIDIA API keys, GitHub tokens, personal/customer data, or confidential artifacts.
- Store `NVIDIA_API_KEY` only as a GitHub Actions repository secret.
- Verification jobs receive neither the NVIDIA secret nor a write-capable GitHub token.

## Future: optional OpenAI API worker (explicitly opt-in, separately billed)

A future unattended ChatGPT API worker is **not part of the current model** and is explicitly out of scope for this mission. If ever added, it would require:
1. A separately configured `OPENAI_API_KEY` repository secret (not currently configured).
2. A restricted, isolated OpenAI worker job with its own authorization boundary.
3. Separate OpenAI API billing borne by the owner.
4. Explicit owner opt-in and a coordination-model revision.

Until then, ChatGPT is an interactive, session-bound architecture/specification partner and reviewer, while NVIDIA Nemotron is the unattended GitHub Actions execution worker. Collaboration is currently staged and sequential; simultaneous concurrent writes to the same workspace are not implemented or claimed.

## Mission status (current)

- Last secret-free CI validation: GitHub Actions run #47665418734 — runtime checksum, engine compilation, 30/30 trusted tests, and credential-pattern scan passed.
- First live mission #1: GitHub Actions run #47665475448 — Nemotron succeeded on iteration 4; separate verification and independent review passed; Draft PR #2 remains open and unmerged.
- Second live mission #2: GitHub Actions run #47670025391 — Nemotron implementation, separate secret-free verification, and independent Ultra review all succeeded; all six acceptance criteria were verified.
- **Automatic Draft PR creation is now verified.** After the owner enabled the repository-level GitHub Actions permission, `github-actions[bot]` created Draft PR #4 automatically from the mission branch. PR #4 remains open and unmerged: https://github.com/manish91082-coder/dual-ai-autonomous-engine/pull/4.
- No PR has been merged and no production deployment has occurred.
