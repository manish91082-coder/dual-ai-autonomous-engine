#!/usr/bin/env python3
"""Bounded GitHub Actions continuation controller for owner-created AUTO-ENG missions.

The controller never executes model-generated source. It reads the issue contract
and persisted mission JSON, then may dispatch exactly one next workflow run after
a newly consumed iteration is safely recorded as PATCH_REJECTED_OR_FAILED.
"""
from __future__ import annotations

import argparse
import base64
import json
import os
import re
import sys
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

API_VERSION = "2022-11-28"
OWNER_BOT = "github-actions[bot]"


def gh_api(method: str, path: str, payload: dict[str, Any] | None = None) -> Any:
    token = os.environ.get("GITHUB_TOKEN", "")
    repo = os.environ.get("GITHUB_REPOSITORY", "")
    if not token or not repo:
        raise RuntimeError("github_action_auth_unavailable")
    url = f"https://api.github.com/repos/{repo}/{path.lstrip('/')}"
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    request = urllib.request.Request(
        url, data=data, method=method.upper(),
        headers={
            "Authorization": f"Bearer {token}",
            "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": API_VERSION,
            "Content-Type": "application/json",
            "User-Agent": "Dual-AI-Studio-Autopilot/1.0",
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            raw = response.read()
            return json.loads(raw.decode("utf-8")) if raw else {}
    except urllib.error.HTTPError as exc:
        raise RuntimeError(f"github_api_http_{exc.code}") from None
    except (TimeoutError, urllib.error.URLError):
        raise RuntimeError("github_api_network_error") from None


def parse_goal_contract(body: str) -> dict[str, Any]:
    start = body.find("<!-- AUTO-AGENT:BEGIN -->")
    end = body.find("<!-- AUTO-AGENT:END -->", start + 1)
    if start < 0 or end < 0:
        raise ValueError("machine_readable_goal_contract_missing")
    raw = body[start + len("<!-- AUTO-AGENT:BEGIN -->"):end].strip()
    if raw.startswith("```"):
        first_newline = raw.find("\n")
        if first_newline < 0:
            raise ValueError("machine_readable_goal_contract_fence_invalid")
        raw = raw[first_newline + 1:]
    raw = raw.strip()
    if raw.endswith("```"):
        raw = raw[:-3].strip()
    contract = json.loads(raw)
    if not isinstance(contract, dict):
        raise ValueError("machine_readable_goal_contract_not_object")
    return contract


def should_continue(
    config: dict[str, Any],
    issue: dict[str, Any],
    state: dict[str, Any],
    before: dict[str, Any],
    actor: str,
) -> tuple[bool, str, int | None]:
    owner = config.get("owner_login")
    if config.get("enabled") is not True:
        return False, "autopilot_disabled", None
    if config.get("schema_version") != 1:
        return False, "autopilot_policy_schema_unsupported", None
    if config.get("max_one_dispatch_per_completed_run") is not True:
        return False, "per_run_dispatch_lock_required", None
    if any(config.get(flag) is not False for flag in ("auto_send", "auto_merge", "auto_deploy")):
        return False, "forbidden_automatic_action_enabled", None
    user = issue.get("user") if isinstance(issue.get("user"), dict) else {}
    if actor not in {owner, OWNER_BOT}:
        app_bot = os.environ.get("DUAL_AI_STUDIO_APP_BOT_LOGIN", "")
        event_name = os.environ.get("GITHUB_EVENT_NAME", "")
        comment_login = os.environ.get("GITHUB_COMMENT_LOGIN", "")
        comment_type = os.environ.get("GITHUB_COMMENT_TYPE", "")
        comment_body = os.environ.get("GITHUB_COMMENT_BODY", "")
        issue_number = issue.get("number")
        app_bot_valid = bool(re.fullmatch(r"[a-z0-9][a-z0-9-]{0,38}\\[bot\\]", app_bot))
        marker_pattern = (
            rf"^<!-- AUTO-AGENT-RESUME -->\\s*"
            rf"<!-- DUAL-AI-CODEX-REVIEW:{issue_number}:[1-9][0-9]*:[0-9a-f]{{40}}:[12] -->"
        )
        if not (
            app_bot_valid and actor == app_bot and event_name == "issue_comment" and
            comment_login == app_bot and comment_type == "Bot" and
            re.match(marker_pattern, comment_body)
        ):
            return False, "actor_not_authorized", None
    if user.get("login") != owner or not str(issue.get("title", "")).startswith("[AUTO-ENG]"):
        return False, "issue_not_owner_auto_eng", None
    if issue.get("state") != "open":
        return False, "issue_not_open", None
    if state.get("issue_number") != issue.get("number"):
        return False, "mission_state_issue_mismatch", None
    current_iteration = state.get("iteration")
    current_calls = state.get("model_calls")
    if type(current_iteration) is not int or type(current_calls) is not int:
        return False, "mission_counters_invalid", None
    before_iteration = before.get("iteration", -1)
    before_calls = before.get("model_calls", 0)
    before_sha = before.get("sha", "")
    if current_iteration <= before_iteration or current_calls <= before_calls or state.get("_blob_sha") == before_sha:
        return False, "no_new_persisted_attempt", None
    if state.get("status") not in config.get("continue_after_statuses", []):
        return False, "mission_status_not_retryable", None
    if state.get("last_test_status") != config.get("required_last_test_status"):
        return False, "test_status_not_retryable", None
    history = state.get("history") if isinstance(state.get("history"), list) else []
    last = history[-1] if history and isinstance(history[-1], dict) else {}
    # A brand-new mission has no state blob to snapshot before iteration 1.
    # Permit that one sentinel transition only when the exact initial baseline
    # is absent and a newly persisted iteration-1 rejection now exists.
    initial_empty_baseline = (
        before_iteration == -1
        and before_calls == 0
        and before_sha == ""
        and current_iteration == 1
    )
    if current_iteration != before_iteration + 1 and not initial_empty_baseline:
        return False, "iteration_counter_not_single_step", None
    if last.get("phase") != "implementation_attempt_rejected" or last.get("iteration") != current_iteration:
        return False, "latest_attempt_not_a_response_rejection", None
    prefixes = config.get("continue_after_reason_prefixes", ["JSONDecodeError:"])
    rejection_reason = str(last.get("reason", ""))
    if not prefixes or not any(rejection_reason.startswith(prefix) for prefix in prefixes):
        return False, "rejection_reason_not_allowlisted", None
    try:
        contract = parse_goal_contract(str(issue.get("body", "")))
    except (ValueError, TypeError, json.JSONDecodeError):
        return False, "goal_contract_unreadable", None
    goal_limit = contract.get("max_iterations")
    if type(goal_limit) is not int or goal_limit < 1:
        return False, "goal_iteration_limit_missing", None
    limit = min(goal_limit, int(config.get("max_iterations_ceiling", 8)))
    if current_iteration >= limit:
        return False, "iteration_budget_exhausted", None
    if current_calls >= int(config.get("max_model_calls", 18)):
        return False, "model_call_budget_exhausted", None
    return True, "bounded_continuation_approved", current_iteration + 1


def _read_state(issue_number: int) -> tuple[dict[str, Any], str]:
    branch = f"auto-agent/goal-{issue_number}"
    path = f".auto-agent/runs/{issue_number}/state.json"
    result = gh_api("GET", f"contents/{path}?ref={branch}")
    encoded = result.get("content", "").replace("\n", "")
    raw = base64.b64decode(encoded, validate=True)
    state = json.loads(raw.decode("utf-8"))
    if not isinstance(state, dict):
        raise ValueError("mission_state_not_object")
    return state, str(result.get("sha", ""))


def snapshot() -> int:
    issue = int(os.environ.get("ISSUE_NUMBER", "0"))
    if issue < 1:
        raise SystemExit("Issue number unavailable; refusing autopilot snapshot.")
    try:
        state, sha = _read_state(issue)
        iteration = state.get("iteration", -1)
        calls = state.get("model_calls", 0)
    except RuntimeError as exc:
        if str(exc) == "github_api_http_404":
            iteration, calls, sha = -1, 0, ""
        else:
            raise
    output = os.environ.get("GITHUB_OUTPUT")
    if not output:
        raise SystemExit("GITHUB_OUTPUT unavailable.")
    with open(output, "a", encoding="utf-8") as stream:
        stream.write(f"iteration={iteration}\nmodel_calls={calls}\nsha={sha}\nready=true\n")
    print("Autopilot pre-attempt checkpoint captured.")
    return 0


def dispatch_lock_marker(run_id: str) -> str:
    if not run_id.isdigit():
        raise ValueError("invalid_workflow_run_id")
    return f"<!-- DUAL-AI-AUTOPILOT-DISPATCH:{run_id} -->"


def load_policy() -> dict[str, Any]:
    config_path = Path(os.environ.get(
        "AUTOPILOT_POLICY_PATH", ".auto-agent/autopilot-policy.json"
    ))
    config = json.loads(config_path.read_text("utf-8"))
    if not isinstance(config, dict):
        raise ValueError("autopilot_policy_not_object")
    return config


def continue_once() -> int:
    config = load_policy()
    issue_number = int(os.environ.get("ISSUE_NUMBER", "0"))
    actor = os.environ.get("GITHUB_ACTOR", "")
    if os.environ.get("BEFORE_SNAPSHOT_READY") != "true":
        print("Autopilot stopped safely: pre-attempt checkpoint is unavailable.")
        return 0
    before = {
        "iteration": int(os.environ.get("BEFORE_ITERATION", "-1")),
        "model_calls": int(os.environ.get("BEFORE_MODEL_CALLS", "0")),
        "sha": os.environ.get("BEFORE_STATE_SHA", ""),
    }
    if issue_number < 1:
        print("Autopilot stopped: issue number unavailable.")
        return 0
    issue = gh_api("GET", f"issues/{issue_number}")
    state, state_sha = _read_state(issue_number)
    state["_blob_sha"] = state_sha
    allowed, reason, next_iteration = should_continue(config, issue, state, before, actor)
    if not allowed:
        print(f"Autopilot stopped safely: {reason}.")
        return 0

    runs = gh_api("GET", "actions/runs?branch=main&per_page=100")
    current_run = os.environ.get("GITHUB_RUN_ID", "")
    if not current_run:
        print("Autopilot stopped safely: workflow run ID is unavailable.")
        return 0
    for run in runs.get("workflow_runs", []):
        if str(run.get("id")) == current_run:
            continue
        if run.get("name") == "AUTO-AGENT Nemotron autonomous loop" and run.get("status") in {"queued", "in_progress"}:
            print("Autopilot stopped: another AUTO-AGENT run is active.")
            return 0

    marker = dispatch_lock_marker(current_run)
    comments = gh_api("GET", f"issues/{issue_number}/comments?per_page=100&sort=created&direction=desc")
    if any(marker in str(item.get("body", "")) for item in comments if isinstance(item, dict)):
        print("Autopilot stopped safely: this workflow run already owns a dispatch lock.")
        return 0

    lock_body = (
        marker + "\n"
        + f"**DUAL AI STUDIO AUTOPILOT:** A one-dispatch lock is set for workflow run {current_run}. "
        + "The controller is submitting one bounded continuation; duplicate dispatch from this run is blocked."
    )
    lock = gh_api("POST", f"issues/{issue_number}/comments", {"body": lock_body})
    lock_id = lock.get("id")
    gh_api("POST", "actions/workflows/auto-agent.yml/dispatches", {
        "ref": os.environ.get("DEFAULT_BRANCH", "main"),
        "inputs": {"issue_number": str(issue_number)},
    })
    accepted_body = (
        marker + "\n"
        + f"**DUAL AI STUDIO AUTOPILOT:** GitHub accepted one continuation dispatch for Issue #{issue_number}. "
        + f"The preceding response was rejected with an allowlisted JSON parser error; persisted iteration is "
        + f"{state['iteration']}. The next run remains within the issue iteration/model-call budget. "
        + "Automatic merge and deployment are disabled."
    )
    if type(lock_id) is int:
        gh_api("PATCH", f"issues/comments/{lock_id}", {"body": accepted_body})
    print(f"Autopilot dispatched one continuation for Issue #{issue_number}; next mission iteration {next_iteration}.")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("mode", choices=("snapshot", "continue"))
    args = parser.parse_args()
    return snapshot() if args.mode == "snapshot" else continue_once()


if __name__ == "__main__":
    raise SystemExit(main())
