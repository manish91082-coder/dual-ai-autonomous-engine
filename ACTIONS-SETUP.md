# AUTO-AGENT one-time setup (public repository)

## 1. Rotate the exposed NVIDIA credential

A file containing an NVIDIA Build API key was uploaded into a chat. Treat that key as compromised. Revoke it in NVIDIA Build and generate a replacement.

NVIDIA key dashboard: https://build.nvidia.com/settings/api-keys

Do not paste the replacement key into ChatGPT, a public Issue, a PR, a source file, or a committed text file.

## 2. Configure the NVIDIA Actions secret

Open:
https://github.com/manish91082-coder/dual-ai-autonomous-engine/settings/secrets/actions

Under **Repository secrets**, create or update:

- Name: `NVIDIA_API_KEY`
- Value: the newly rotated NVIDIA Build key entered directly in GitHub.

The screenshot previously showed the secret name exists. GitHub masks its value, so neither this assistant nor GitHub's listing API can confirm whether it contains the rotated credential. Replacing it with a newly generated key is the safe path.

## 3. First secret-free validation

The trusted-runtime validation workflow is:
`.github/workflows/ci.yml`

It runs on relevant pushes and can also be manually dispatched. Latest recorded run:
https://github.com/manish91082-coder/dual-ai-autonomous-engine/actions/runs/47653764417

Result: runtime SHA-256 verified, trusted engine compiled, 23/23 unit tests passed, token-pattern scan passed. This is not a live NVIDIA API test.

## 4. Submit a mission

Open Issues → New issue → **AUTO-ENG Mission**.

- Keep the title prefix `[AUTO-ENG]`.
- Fill the JSON between `<!-- AUTO-AGENT:BEGIN -->` and `<!-- AUTO-AGENT:END -->`.
- Include a clear goal and concrete acceptance criteria.
- Submit only public-safe context because the repository and Issues are public.

The AUTO-AGENT workflow has a job-level allowlist for `manish91082-coder` before the runner starts or the secret is injected.

## 5. ChatGPT Go manual review

No OpenAI API key is used in this configuration.

After Nemotron reports an iteration, review the proposed patch/status in the Issue or draft PR using your signed-in ChatGPT Go session. To send feedback back into the autonomous loop, add an issue comment that begins exactly with:

```text
<!-- AUTO-AGENT-RESUME -->
Your review feedback and requested corrections here.
```

Only an owner-authored comment with this marker resumes a mission. The next Nemotron iteration incorporates the feedback.

## 6. Production deployment

Production deployment is not automatic.

The workflow `.github/workflows/production-deploy.yml` is deliberately fail-closed and currently contains no deployment adapter. Before enabling any production path:

1. Configure a GitHub Environment named `production`.
2. Set required reviewers / deployment protection rules for that Environment.
3. Have a trusted engineer add and review a deployment adapter.
4. Add only least-privilege deployment credentials as Environment secrets.
5. Test the deployment adapter against a non-production target first.

Never provide production secrets to the autonomous coding or verification jobs.

## 7. Public repository and cost limits

GitHub standard hosted runners for public repositories have no per-minute compute charge, but platform limits still apply. NVIDIA Free Prototype endpoints are rate-limited and are not a guaranteed unlimited service. The workflow pauses on its model-call/iteration budget and has no paid fallback.

Do not put confidential project material in this public repository.
