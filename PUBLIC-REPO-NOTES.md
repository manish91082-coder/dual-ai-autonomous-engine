# Public repository operating notes

- Standard GitHub-hosted runners in public repositories have no per-minute compute charge. This is not an unlimited service guarantee: workflow duration, matrix size, concurrency, queue, event-rate, API, storage, and abuse-prevention limits still apply.
- All committed code, Issues, pull requests, and task context are public. Submit only public-safe goals and data.
- Never commit or post NVIDIA API keys, GitHub tokens, personal/customer data, or private project artifacts.
- Before enabling the agent workflow, enforce the owner allowlist in the workflow job-level `if` condition before runner allocation and secret injection. The Python allowlist is a second gate, not a replacement.
- Store `NVIDIA_API_KEY` only as a GitHub Actions repository secret.
- Test jobs must receive neither the NVIDIA secret nor a write-capable GitHub token.
- Production deployment must remain a manually approved, protected environment.
- NVIDIA Free Prototype endpoints have independent rate limits and availability constraints.

The autonomous engine bundle is prepared separately. Until its workflow and engine source files are uploaded and Actions secrets are configured, this repository is documentation scaffolding only and does not autonomously execute missions.
