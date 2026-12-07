# Dual AI Studio and AUTO-AGENT setup

This repository is the durable coordination and execution plane for **Dual AI Studio**, a Chrome-first Dual Intelligence Engineering Ecosystem. The Chrome Manifest V3 extension is the primary user-facing cockpit; ChatGPT Go is the interactive architect/reviewer; NVIDIA Nemotron runs bounded engineering missions through GitHub Actions; Nemotron Ultra independently reviews; GitHub stores issues/contracts, state, evidence and Draft PRs.

## 1. Required model secret

AUTO-ENG missions require the repository Actions secret:

- Name: NVIDIA_API_KEY
- Store the value directly in GitHub → Settings → Secrets and variables → Actions.
- Do not commit, paste into a public Issue, add to a workflow log, or send the value to ChatGPT.

If the key may have been exposed, revoke it in NVIDIA Build and replace it directly in GitHub. The repository and workflow APIs cannot read back a stored secret value, so a masked secret name is not proof that its value is current.

The NVIDIA key is injected only into the bounded owner-gated build and independent-review jobs. The fresh verification job does not receive the NVIDIA key. Do not add an OPENAI_API_KEY: the current ChatGPT Go role is interactive/manual and no unattended ChatGPT API worker is part of the cost decision.

## 2. Start a bounded AUTO-ENG mission

1. Open Issues → New issue → **AUTO-ENG Mission**.
2. Create a title beginning with [AUTO-ENG].
3. Describe one goal and measurable acceptance criteria in the JSON between AUTO-AGENT:BEGIN and AUTO-AGENT:END.
4. Include only public-safe context. Issues, comments, branches, commits, workflow summaries and pull requests in this repository are public.
5. Keep the allowed_paths list narrow. Never permit changes to .github/, engine/, engine_tests/, .auto-agent/runtime, policy or security boundaries unless a separately reviewed maintenance PR authorizes that exact change.
6. Submit the issue. The owner-gated issue-open event starts the bounded Nemotron workflow.
7. Review the status/evidence comments and generated Draft PR. ChatGPT Go feedback is submitted only through an owner-authored issue comment beginning with:

```text
<!-- AUTO-AGENT-RESUME -->
Your review feedback and requested corrections here.
```

The controller accepts only a fresh eligible persisted rejection, valid mission contract, owner identity, budgets, state hash and concurrency/lock checks. It does not perform blind retries.

## 3. Execution and verification model

The active workflow is .github/workflows/auto-agent.yml.

- Triage and acceptance: nvidia/nemotron-3.5-lightning-30b-a3b
- Implementation: nvidia/nemotron-3.5-super-vl-120b-a12b using the evidence-based low-reasoning profile
- Independent review: nvidia/nemotron-3-ultra-550b-a55b

The configured ceiling is at most 8 iterations and 18 model calls per mission, subject to lower per-mission contract budgets and NVIDIA endpoint limits.

The workflow reconstructs the pinned trusted runtime, stages the continuation controller and policy outside the mutable mission checkout, and records a pre-attempt checkpoint. Generated project code is verified later on a separate fresh runner without the NVIDIA key, without write-capable GitHub credentials, and under the trusted read-only/network-disabled test policy. A successful acceptance review produces a Draft PR for human review.

Automatic message sending, merge and deployment are disabled. The historical Mission #5 is exhausted at iteration 6/6 and must not be reset or reused.

## 4. Validate the trusted execution foundation

Workflow: .github/workflows/ci.yml

It runs the trusted runtime checksum/compile checks, engine safety suite, workflow JSON allowlist validation, bounded-controller tests, dispatch smoke tests where the owning PR selector applies, NVIDIA response-conformance tests where selected, and credential-pattern scan.

Latest verified PR #22 main-merge run:
https://github.com/manish91082-coder/dual-ai-autonomous-engine/actions/runs/47833013933

The live GITHUB_TOKEN dispatch bootstrap was separately proven:
- Sender: https://github.com/manish91082-coder/dual-ai-autonomous-engine/actions/runs/47833013800
- Exact correlated receiver: https://github.com/manish91082-coder/dual-ai-autonomous-engine/actions/runs/47833040595

A green dispatch smoke test proves the GitHub sender/receiver event path only. It does not prove a complete NVIDIA mission or Chrome browser E2E.

## 5. Build and obtain Chrome extension inspection packages

The immutable owner-supplied v2.2.5 source and hash-pinned v2.2.6/v2.3.0 reconstruction layers are in extension/.

The extension source workflow is .github/workflows/extension-source-validation.yml. It runs for pull requests that change extension/** and can be manually started from **Actions → Dual AI Studio extension source validation → Run workflow**.

It validates v2.2.5 provenance, reconstructs and tests v2.2.6 and v2.3.0, and uploads:
- dual-ai-studio-v2.2.6-unpacked-inspection
- dual-ai-studio-v2.3.0-unpacked-inspection

Artifacts are retained for 30 days. Download them from the successful workflow run's Artifacts section and inspect before use. Read extension/README.md for the exact, owner-controlled Windows unpacked-extension update procedure.

Important:
- Do not use Load unpacked on a new folder if preserving the current extension ID is required.
- Back up the current Loaded from folder and Chrome profile workspace/storage before any update.
- Copy the approved package into the same Loaded from directory only after the backup and compatibility checks.
- Re-check the extension ID, version, service worker and workspace/history after Reload.
- The optional v2.3.0 GitHub control channel stays OFF unless explicitly enabled by the user after the public-data disclosure.
- A CI artifact cannot silently update the user's local Chrome profile.

The package manifest currently records live_chrome_verified=false. Do not change this until the live browser acceptance tests have passed with evidence.

## 6. Deployment policy

Production deployment is deliberately fail-closed. There is no automatic production adapter.

Before any future production path is considered:
1. Configure a GitHub Environment named production.
2. Require designated human reviewers/deployment protection.
3. Add and separately review a least-privilege deployment adapter.
4. Keep deployment credentials in the protected Environment, not in build or verification jobs.
5. Test with a non-production target.

No agent may merge or deploy automatically under the current project governance.

## 7. Public repository, privacy and cost

- Treat all repository content as public.
- Never place API keys, PATs, passwords, customer data, local paths, browser history or private conversation content in Issues, comments, commits, artifacts or logs.
- No OpenAI API spend or paid model fallback is configured.
- GitHub-hosted runner compute and NVIDIA free/prototype endpoints remain subject to platform quotas, time limits and availability.
- If a model call or safety gate fails, the mission pauses or consumes only its specifically permitted bounded continuation. Do not reset a budget or manufacture a failure to trigger a retry.

## 8. Canonical project continuity

Read docs/DUAL-AI-STUDIO-MASTER-CONTINUITY.md before continuing work in a new chat. It is the single authoritative cross-chat goal/status/roadmap file. Issue #9 is the operational product acceptance tracker. Keep both synchronized after substantial project changes.
