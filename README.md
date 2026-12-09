# Dual AI Studio

**A Chrome-first, goal-once Dual Intelligence Engineering Ecosystem.** Dual AI Studio connects its browser cockpit, bounded NVIDIA Nemotron engineering, a ChatGPT-plan-backed local Codex reviewer, and GitHub orchestration into one evidence-backed workflow.

The **Chrome Manifest V3 extension is the primary user-facing cockpit**. GitHub is the durable coordination and project-memory plane, not the product's only interface.

## Product goal

A user submits one public-safe goal from the existing Chrome extension. After the one-time local Codex bootstrap, Dual AI Studio carries that goal through a controlled, auditable engineering loop without per-step ChatGPT Send or manual reply-import clicks:

1. Capture the goal and deliberately selected context in the browser.
2. Write a public-safe GitHub Issue with a machine-readable contract and acceptance criteria.
3. Let NVIDIA Nemotron plan and perform bounded implementation through GitHub Actions.
4. Persist mission state, commits, run IDs and evidence in GitHub.
5. Verify the proposed changes on a fresh runner that receives no model secret.
6. Ask NVIDIA Nemotron Ultra to independently review the acceptance criteria.
7. Open an evidence-backed Draft PR when the contract is satisfied.
8. Ask the local Codex CLI, authenticated with the user's ChatGPT Go account, to review the exact Draft PR/mission evidence in a read-only scratch workspace.
9. If Codex reports eligible changes, post structured feedback to the GitHub Issue and resume the existing bounded Nemotron workflow automatically.
10. Surface Nemotron/Codex status, blockers, errors and evidence in the Chrome cockpit; keep final merge and production deployment under explicit human approval.

**Definition of done:** one real public-safe goal completes this browser-to-Draft-PR-to-review loop, with preserved extension identity/workspace, independent verification, visible evidence and human-controlled final approval. A green CI check, a receiver trigger, a connected badge or a model response by itself is not product completion.

## Intelligence roles

| Component | Responsibility |
|---|---|
| Chrome Manifest V3 extension | Primary cockpit: browser interaction, connection status, controlled context handoff, model controls, GitHub mission/status and visible results |
| ChatGPT Go / Codex CLI | Plan-backed local Codex reviewer, using the owner's existing ChatGPT Go sign-in and usage allowance |
| NVIDIA Nemotron | Bounded mission triage and implementation worker in GitHub Actions |
| NVIDIA Nemotron Ultra | Independent high-reasoning review against acceptance criteria and evidence |
| GitHub | Shared durable coordination plane: issues/contracts, comments, branches, commits, mission state, run history, evidence and Draft PRs |
| GitHub Actions | Ephemeral execution, bounded automation and fresh secret-free verification |

**Automation design:** use the official Codex CLI local client signed in to the user's existing ChatGPT Go account. This is not the same as driving the dual ai studio 6 ChatGPT web transcript; it is a separate supported Codex client using the ChatGPT plan's Codex allowance. No OPENAI_API_KEY, OpenAI Platform API billing or paid fallback is used. Codex quota limits apply. The extension does not scrape ChatGPT web pages or auto-send browser messages.

## One-time credentials; no per-mission key/token setup

The product requirement is **provision once, reuse automatically**. Do not ask the owner to paste GitHub tokens, NVIDIA keys, Codex auth or the project rules for every goal.

- Current v2.3.0 keeps the existing repository-scoped GitHub PAT in local Chrome-profile data; preserve it during compatibility and do not request a repeat paste.
- Target v2.4.0+: migrate to a repository-only GitHub App installed once. Store its private key in Windows Credential Manager through the Native Messaging bootstrap; mint/cache/renew one-hour installation tokens automatically. Keep short-lived tokens in memory only, and never write the private key to GitHub or extension storage.
- Autonomous Nemotron jobs use the existing GitHub Actions NVIDIA_API_KEY repository secret, configured once and injected into each eligible workflow. They do not depend on the current browser NVIDIA key.
- Current v2.3.0 optional direct-NVIDIA browser key uses chrome.storage.session and may be cleared by browser restart/reload. This remains a legacy interactive feature; do not require it for goal-once autonomous missions. If retained in v2.4.0, use a protected OS credential broker rather than session storage.
- Sign in to local Codex CLI once with ChatGPT Go. Prefer the supported OS credential store; Codex automatically refreshes ChatGPT session tokens during use. Keep auth local and never export it to GitHub.
- Normal restart: restore readiness and silently renew. Real revocation, lost key, compromised credential or provider quota exhaustion: pause once with a redacted reason; never loop credential prompts or switch to a paid API fallback.
- Store canonical project rules in the GitHub Issue contract and Master Continuity. Each mission inherits them automatically; no repeated prompt/rules paste.
- Final merge/deployment remains the only routine human approval. PC/Chrome must be online when local Codex review is due; if offline, that stage waits safely.

## Goal-once automation target (tracked by Issue #37)

**Target experience:** enter one goal and submit once in the extension Autonomous mode. Thereafter GitHub/Nemotron and local ChatGPT-plan Codex review run without manual ChatGPT Send, Import latest reply or per-step status clicks.

- Existing GitHub Actions remains the Nemotron build + fresh secret-free verification + Nemotron Ultra reviewer + Draft PR execution plane.
- A new, one-time-installed Chrome Native Messaging host will let the MV3 service worker invoke a bounded local Codex CLI review in the user's existing WSL environment.
- Codex CLI signs in once with the owner's ChatGPT Go account. `codex exec` returns schema-validated review output. The Codex process is read-only and receives only public-safe issue/PR diff and test/review evidence.
- After migration, the Native Messaging host reads the GitHub App private key only from Windows Credential Manager to mint short-lived repository-scoped installation tokens; the extension holds the returned token in memory only. The host never receives the legacy GitHub PAT, NVIDIA key, Codex auth cache or browser transcript. Current v2.3.0 keeps its existing PAT for compatibility until the App migration is accepted.
- Eligible `NEEDS_CHANGES` results can trigger the existing bounded AUTO-AGENT resume contract. Codex review is capped at two cycles per mission; Go quota exhaustion pauses, with no API-key or paid-model fallback.
- The Codex host is event-driven, not an always-on local server. Chrome and the PC must be running for local Codex review; if offline, the review remains pending until the local host is available. Nemotron's GitHub-hosted jobs can continue independently.
- Do not register a persistent self-hosted runner to this public repository. Do not place ChatGPT OAuth cache in GitHub, Issues, Actions secrets, artifacts or commits.
- This architecture is **planned, not shipped** in v2.3.0. The current web bridge's manual Send/import actions remain available as legacy interactive functions but are not the desired automated mission path.
- After the one-time bootstrap, owner approval remains required only for final merge/production deployment, not for intermediate AI handoffs.
## Repository map

| Path | Purpose |
|---|---|
| extension/ | Immutable v2.2.5 source provenance, hash-pinned v2.2.6/v2.3.0 patches and overlays, materializers, validators and install guidance |
| .github/workflows/auto-agent.yml | Owner-gated Nemotron mission lifecycle: plan/build, bounded continuation, isolated verification, independent review and Draft PR handoff |
| .github/workflows/ci.yml | Secret-free trusted-runtime, safety, controller, dispatch and response-contract validation |
| .github/workflows/autopilot-dispatch-smoke.yml | Zero-inference GITHUB_TOKEN → workflow_dispatch → exact correlated receiver verifier |
| .github/workflows/extension-source-validation.yml | Reconstructs and validates extension source; uploads v2.2.6 and v2.3.0 inspection artifacts |
| .auto-agent/ | Trusted runtime shards, mission policies and bounded automation policy |
| docs/DUAL-AI-STUDIO-MASTER-CONTINUITY.md | Single canonical cross-chat project goal, architecture, checkpoint and execution plan |
| Issue #9 | Product-level browser-to-agent E2E acceptance tracker |

## Verified engineering foundation

Verified 7 December 2026:

- The bounded Nemotron/GitHub runtime, policy gates, source provenance and extension reconstruction pipeline are present in main.
- PR #21 and PR #22 merged the zero-inference workflow-dispatch smoke verifier and its empty-response fallback.
- Main validation Run #47833013933 succeeded.
- Live sender Run #47833013800 completed successfully and confirmed the exact correlated receiver Run #47833040595 also completed successfully.
- The PR validation matrix for the dispatch fallback passed 101/101 tests, five workflow JSON allowlists, the pinned trusted-runtime checksum and credential-pattern scan.

This proves the **GitHub dispatch bootstrap**, not the complete product. The fresh Nemotron mission lifecycle and live Chrome extension/browser handoff still have separate acceptance gates in Issue #9.

## Chrome extension releases

The original owner-supplied v2.2.5 archive is immutable and preserved as 29 ordered Base64 shards. Its SHA-256 is pinned in extension/package-manifest.json.

Reproducible release layers:

- **v2.2.5:** immutable owner-supplied source baseline.
- **v2.2.6:** stream lifecycle, cancellation, API deadlines and workspace snapshot-persistence hardening.
- **v2.3.0:** opt-in GitHub control channel and explicit public-data disclosure; control channel remains OFF by default.

Read extension/README.md before preparing or installing an update. The extension source workflow uploads two 30-day inspection artifacts:
- dual-ai-studio-v2.2.6-unpacked-inspection
- dual-ai-studio-v2.3.0-unpacked-inspection

The workflow can be run from **Actions → Dual AI Studio extension source validation → Run workflow**, runs on a PR that changes extension/**, and now also runs on a `main` push when extension/** or the workflow itself changes. This validates the merged main tree, not only the pre-merge PR head. These are inspection artifacts, not silent updates. The merged bridge contract suite now has 14 source-based tests for status, visible-history import, latest assistant reply import and user-controlled composer insertion. Owner screenshots from 2026-12-08 record two successive checkpoints for the existing Windows unpacked extension under ID `bblogjmaoligcidaldejplhjnodplnmm`. The earlier direct version evidence showed v2.3.0, NVIDIA 3/3 model checks PASS · HTTP 200, GitHub Connected/heartbeat, and ChatGPT `dual ai studio 5` Connected / Composer detected. The latest screenshot after laptop restart shows the same extension workspace ID and a successful explicit bridge handshake to ChatGPT conversation `dual ai studio 6`: Connected · visible session, Composer detected, and DOM diagnostics roles=0, turn-key=2, content-search=4; NVIDIA still displays 3/3 verified and heartbeat is enabled. This is a live connection/status checkpoint, not proof that history was imported. The screenshot's active local workspace is titled `sabse latest cutting edge advance...` with 13 existing messages, which is not clearly the Dual AI Studio product workspace. Before importing, create/select the dedicated Dual AI Studio workspace and set its Project Context goal, because visible history/latest-reply imports append into whichever local workspace is active. The 14-test bridge contract proves the source behavior in a mocked DOM, not live import. The manifest intentionally remains `live_chrome_verified=false` until actual history import, controlled two-way handoff, fresh browser-to-Draft-PR mission and ChatGPT feedback are evidenced. Preserve the current installation; no reinstall or credential rotation is required.

## Start a bounded engineering mission

1. Open Issues and choose **AUTO-ENG Mission**.
2. Use a title beginning with [AUTO-ENG] and provide one measurable goal.
3. Complete the JSON task contract, including public-safe context, allowed paths, iteration budget and acceptance criteria.
4. Keep the Issue, comments and generated branch/PR contents public-safe.
5. Follow the workflow status and evidence comments. When review feedback is needed, an owner-authored comment beginning with <!-- AUTO-AGENT-RESUME --> resumes the bounded mission.
6. Review the Draft PR and test evidence. Merge only after human review.

The configured autopilot has a maximum mission ceiling of 8 iterations and 18 model calls. The policy may stop earlier. Automatic message sending, merge and deployment are disabled. The exhausted historical Mission #5 must not be reset or reused.

## Security, cost and deployment boundaries

- This repository is public. Source, Issues, PRs, artifacts, workflow summaries and comments may be visible to everyone.
- Never commit or paste API keys, PATs, passwords, private conversation text, browser history, local paths, customer records or confidential project material.
- NVIDIA_API_KEY is stored only as a GitHub Actions repository secret and is available only to bounded owner-gated build/review jobs. Do not try to read it back through the API.
- Current v2.3.0 GitHub PAT remains in local Chrome-profile data during compatibility. Its optional NVIDIA browser key uses chrome.storage.session and can be cleared on restart; this legacy key is not required for autonomous missions, which use the separate GitHub Actions NVIDIA_API_KEY secret. Do not place either credential in repository files.
- Generated project code is not executed in the job holding the NVIDIA key. Verification runs separately without that key and with the trusted read-only/network-disabled test policy.
- GitHub-hosted runner compute for public repositories is subject to GitHub platform limits; NVIDIA model endpoints have their own quota and availability limits. Free infrastructure does not mean unlimited inference.
- Production deployment is fail-closed. No deployment adapter, automatic merge or unattended production path is enabled.

## Project continuity

The canonical project handoff is docs/DUAL-AI-STUDIO-MASTER-CONTINUITY.md. Read it together with Issue #9 before starting new work. The continuity file is the single authoritative cross-chat memory; do not create competing project-status documents.


**Post-restart acceptance safety:** confirm both the selected ChatGPT conversation and the active local workspace before clicking Import visible history. Imports append to the active workspace; a conversation tab selection does not automatically select or create a matching workspace. The extension guide documents the safe sequence.