# First Autonomous Mission — Smoke-Test Record

This document is a concise smoke-test record for the AUTO-AGENT autonomous engineering workflow in this repository. It documents the intended mission lifecycle and current status. It is **not** evidence that a live autonomous mission has completed.

## Status

- Mission lifecycle documented: pending first live run completion.
- CI validation run #47665418734 passed: runtime bundle checksum verified, trusted engine compiled, 30/30 unit tests passed, credential-pattern scan passed. This validates the bundle and CI workflow; it does not prove a live NVIDIA inference call or a completed autonomous mission.
- Iterations 1 and 2: successful NVIDIA planning and implementation calls, each followed by a PASS result from the separate secret-free verification job.
- Scope enforcement: previous oversized patch proposals were rejected before any project patch was applied; rejected output consumed the bounded iteration and model-call budget.
- Current iteration: 4, continuing within existing iteration and model-call budgets.
- Live NVIDIA inference call for this mission: not yet evidenced.
- Completed autonomous mission: not yet evidenced.
- Production deployment: not performed; requires human approval.

Do not treat any model assertion, plan, patch, or review in this document as proof of completion. Completion requires a separate verification job reporting PASS and an independent Nemotron review verifying every acceptance criterion with evidence.

## Mission Lifecycle

The following seven stages are executed in sequence:

### 1. Goal submission

An owner opens a GitHub Issue using the AUTO-ENG Mission template with the `[AUTO-ENG]` title prefix. The issue contains a clear goal, context, and testable acceptance criteria in the JSON contract. Only public-safe context is submitted; no credentials or private data are included.

### 2. Nemotron planning

NVIDIA Nemotron plans the mission within the safety contract: maximum iterations and model calls, bounded patch size and file count, and no modification of `.github/`, `engine/`, `engine_tests/`, `.auto-agent/`, or security policy files.

### 3. Bounded patch generation

The implementation model generates a bounded code patch. The patch is limited to files the workflow is authorized to touch and is reviewed for secret patterns before submission.

### 4. Secret-free isolated verification

A separate fresh verification job runs with no NVIDIA API key and no write-capable GitHub token. It uses a read-only source mount and network-disabled test containers. Generated project code is never executed in a job that has the NVIDIA secret. The job reports PASS or FAIL; no result is assumed.

### 5. Independent Nemotron review

A separate Nemotron review model independently verifies the patch and acceptance criteria, citing evidence for each criterion. A model assertion alone is not proof of completion.

### 6. Automatic continuation or safe pause

If verification and review pass, the workflow continues to the next bounded iteration within the mission budget. If quotas, time budgets, endpoint limits, or safety checks fail, the mission pauses safely. No paid model fallback is configured.

### 7. Draft pull-request handoff

On verified completion, the system opens a draft pull request. Draft PRs require human review. The system never auto-merges and never deploys to production.

## Reviewers and Approvals

- **ChatGPT Go** is a visible, manual reviewer only. No OpenAI API calls or unattended ChatGPT web automation are used. Feedback is provided through an owner-authored issue comment beginning with `<!-- AUTO-AGENT-RESUME -->`.
- **Production deployment** requires human approval. Production deployment remains disabled until a trusted deployment adapter and a protected GitHub Environment with required reviewers are configured. No autonomous job may deploy directly to production.

## Evidence Required Before Claiming Completion

This smoke-test record cannot be marked passed until:

1. A separate verification job reports PASS for this mission.
2. An independent Nemotron review verifies every acceptance criterion with evidence.
3. The draft pull-request handoff is observed in the repository.

Until that evidence exists, this document records intent only.
