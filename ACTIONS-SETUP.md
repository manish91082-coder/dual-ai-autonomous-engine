# One-time Actions setup (public repository)

## Critical: rotate the uploaded NVIDIA credential

A file containing an NVIDIA Build API key was uploaded into a chat. Treat that credential as compromised. Revoke it in NVIDIA Build and create a replacement. Do not upload the replacement to ChatGPT, issues, pull requests, or repository files.

NVIDIA key dashboard: https://build.nvidia.com/settings/api-keys

## Add the replacement as a GitHub Actions secret

Open:
https://github.com/manish91082-coder/dual-ai-autonomous-engine/settings/secrets/actions

Choose **New repository secret**:

- Name: `NVIDIA_API_KEY`
- Secret: paste the newly rotated NVIDIA Build key locally in the GitHub form.

The workflow reads the secret at runtime. The key must never be committed to Git.

## Public-repository warning

This repository is public. All committed files, Issues, Pull Requests, workflow metadata, and task descriptions can be read by anyone. Submit only public-safe goals and context. Never put private source code, customer records, personal data, credentials, or confidential project details in an Issue.

## ChatGPT Go configuration

No OpenAI API key is used in this mode. ChatGPT Go participates through the existing signed-in browser session and manual review/handoff in Dual AI Studio. It is not an unattended server-side API participant.

## Current status

Adding this secret alone does not enable the autonomous runner until the engine source and workflow implementation have been uploaded and checked in Actions. Do not treat a green NVIDIA API test in Dual AI Studio as proof that GitHub Actions is configured.
