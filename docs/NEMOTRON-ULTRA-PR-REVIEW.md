# Owner-triggered Nemotron Ultra review for Draft PR #31

The read-only review workflow is defined in `.github/workflows/nemotron-ultra-pr-review.yml`. It starts only from a newly created PR conversation comment authored by `manish91082-coder` on PR #31 in the canonical repository. The workflow checks out trusted `main`, not the target PR branch.

## Safe failure reporting and retry discipline

Unexpected reviewer exceptions are reported using only a fixed stage identifier and the exception class. Exception messages, tracebacks, raw provider payloads, diffs, prompts and credentials must never be written to the report or Actions summary.

An `incomplete` report with `unexpected_internal_error` does not establish whether the NVIDIA provider accepted or completed the inference request. Do not blindly post another marker or repeat inference. Inspect the sanitized stage/class evidence first, fix and validate the trusted reviewer path, then obtain an explicit owner decision before any additional provider attempt.

## Trigger marker

After this workflow has been merged into `main`, obtain the current head SHA from PR #31 and post exactly one line as a comment on that PR:

```text
<!-- DUAL-AI-ULTRA-REVIEW v1 pr=31 head=<40-character-lowercase-head-sha> -->
```

The SHA must match the current PR head. The original head recorded when Issue #32 was opened was `7f13dbdaa5aa04a851d015a462c32799f4b1d6ac`; do not reuse it if the branch has changed.

## Safety and evidence

- Owner identity, repository, PR number, owner-authored PR, open/Draft/unmerged state, same-repository head/base, `main` base branch, marker syntax, exact three-file allowlist and current head SHA are checked before inference.
- A successful current-head `Dual AI Studio extension source validation` Actions run is required. The most recent matching run must be completed successfully.
- The unified diff and task specification are fetched through the GitHub API as untrusted data. No PR branch is checked out, imported or executed.
- The pinned model is `nvidia/nemotron-3-ultra-550b-a55b`. One bounded inference request is sent; asynchronous status polling is not a second inference attempt.
- The head SHA and latest successful validation-run identity are checked again after inference. Stale results are discarded.
- Results are sanitized and published as an ordinary machine-generated issue comment, with a machine-readable Actions artifact. The workflow cannot submit an APPROVE/REQUEST_CHANGES review, change source, merge, mark the PR ready or deploy.
- The JSON response schema is strict: duplicate keys, missing criteria, extra fields, invalid values and malformed tool-call envelopes are rejected. Raw provider responses and credentials are not logged.
- A review comment is advisory evidence only. The repository owner remains responsible for the decision.

## Trigger only after human merge

Do not add the trigger marker while the review workflow itself is still a Draft PR or before it is merged to `main`. A comment posted before the workflow exists on the default branch will not perform the intended review.

The workflow does not establish the live Chrome composer/history bridge, local backup integrity, or successful NVIDIA inference inside the extension UI. Those remain separate product acceptance gates.
