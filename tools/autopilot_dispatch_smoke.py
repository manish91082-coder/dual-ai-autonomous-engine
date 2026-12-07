#!/usr/bin/env python3
"""Prove one bounded GITHUB_TOKEN -> workflow_dispatch -> receiver round trip.

The sender uses only the short-lived, job-scoped GITHUB_TOKEN. No inference,
repository writes, issue mutations or deployment are performed.

Exit codes:
  0: the uniquely identified receiver run completed successfully.
  2: invalid local configuration or malformed dispatch metadata.
  3: GitHub API rejected the dispatch or returned an invalid response.
  4: the receiver did not complete before the bounded timeout.
  5: the identified receiver completed unsuccessfully or failed identity checks.
"""
from __future__ import annotations

import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from typing import Any, Callable

API_VERSION = "2022-11-28"
DEFAULT_API_BASE = "https://api.github.com"
RUN_ID_PATTERN = re.compile(r"^[0-9]{6,20}$")
WORKFLOW_PATTERN = re.compile(r"^[A-Za-z0-9_.-]+\.ya?ml$")


class SmokeError(RuntimeError):
    """A sanitized, user-safe smoke-test failure."""


@dataclass(frozen=True)
class ReceiverResult:
    run_id: int
    run_number: int
    conclusion: str
    display_title: str


def api_request(
    method: str,
    url: str,
    token: str,
    payload: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Send a GitHub REST request without exposing credentials or response bodies."""
    headers = {
        "Accept": "application/vnd.github+json",
        "Authorization": f"Bearer {token}",
        "X-GitHub-Api-Version": API_VERSION,
        "User-Agent": "dual-ai-autopilot-dispatch-smoke/1.0",
    }
    data = None if payload is None else json.dumps(payload).encode("utf-8")
    request = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(request, timeout=20) as response:
            status = response.status
            raw = response.read()
    except urllib.error.HTTPError as exc:
        raise SmokeError(f"github_api_http_{exc.code}") from None
    except (urllib.error.URLError, TimeoutError):
        raise SmokeError("github_api_transport_failure") from None

    if status == 204 or not raw:
        return {}
    try:
        result = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        raise SmokeError("github_api_invalid_json") from None
    if not isinstance(result, dict):
        raise SmokeError("github_api_unexpected_response")
    return result


def _is_expected_receiver_metadata(
    run: Any,
    *,
    expected_title: str,
    branch: str,
    workflow_file: str,
    sender_run_id: str,
) -> bool:
    """Match a receiver by the sender's unique correlation title and fixed metadata."""
    if not isinstance(run, dict):
        return False
    run_id = run.get("id")
    path = str(run.get("path", "")).split("@", 1)[0]
    expected_path = f".github/workflows/{workflow_file}"
    return (
        type(run_id) is int
        and run_id > 0
        and str(run_id) != sender_run_id
        and run.get("display_title") == expected_title
        and run.get("event") == "workflow_dispatch"
        and run.get("head_branch") == branch
        and path == expected_path
    )


def _is_expected_receiver(
    run: Any,
    *,
    receiver_run_id: int,
    expected_title: str,
    branch: str,
    workflow_file: str,
    sender_run_id: str,
) -> bool:
    """Validate both the exact run ID and all expected receiver metadata."""
    return (
        isinstance(run, dict)
        and run.get("id") == receiver_run_id
        and type(run.get("id")) is int
        and _is_expected_receiver_metadata(
            run,
            expected_title=expected_title,
            branch=branch,
            workflow_file=workflow_file,
            sender_run_id=sender_run_id,
        )
    )


def dispatch_and_wait(
    *,
    repository: str,
    workflow_file: str,
    branch: str,
    sender_run_id: str,
    token: str,
    api_base: str = DEFAULT_API_BASE,
    timeout_seconds: int = 180,
    poll_interval_seconds: int = 5,
    requester: Callable[..., dict[str, Any]] = api_request,
    monotonic: Callable[[], float] | None = None,
    sleeper: Callable[[float], None] | None = None,
) -> ReceiverResult:
    """Dispatch once and verify the receiver by exact run ID or unique correlation."""
    if not re.fullmatch(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", repository):
        raise ValueError("invalid_repository")
    if not WORKFLOW_PATTERN.fullmatch(workflow_file):
        raise ValueError("invalid_workflow_file")
    if not branch or any(char.isspace() for char in branch):
        raise ValueError("invalid_branch")
    if not RUN_ID_PATTERN.fullmatch(sender_run_id):
        raise ValueError("invalid_sender_run_id")
    if not token:
        raise ValueError("missing_github_token")
    if timeout_seconds < 0 or poll_interval_seconds < 0:
        raise ValueError("invalid_timeout")

    clock = monotonic or time.monotonic
    sleep = sleeper or time.sleep
    api_base = api_base.rstrip("/")
    encoded_workflow = urllib.parse.quote(workflow_file, safe="")
    root = f"{api_base}/repos/{repository}"
    dispatch_url = f"{root}/actions/workflows/{encoded_workflow}/dispatches"
    expected_title = f"AUTOPILOT_DISPATCH_RECEIVER_{sender_run_id}"

    # Dispatch exactly once. Prefer GitHub's response ID, but support an empty
    # successful response by locating the uniquely correlated receiver run.
    dispatch = requester(
        "POST",
        dispatch_url,
        token,
        {"ref": branch, "inputs": {"mode": "receiver", "correlation_id": sender_run_id}},
    )
    receiver_run_id = dispatch.get("workflow_run_id")
    if receiver_run_id is not None and (
        type(receiver_run_id) is not int or receiver_run_id < 1
    ):
        raise ValueError("dispatch_response_invalid_workflow_run_id")

    query = urllib.parse.urlencode(
        {"event": "workflow_dispatch", "branch": branch, "per_page": 100}
    )
    runs_url = f"{root}/actions/workflows/{encoded_workflow}/runs?{query}"
    run_url = (
        f"{root}/actions/runs/{receiver_run_id}"
        if receiver_run_id is not None
        else None
    )
    deadline = clock() + timeout_seconds
    while True:
        if run_url is None:
            # Some successful dispatch responses have no JSON body. Search only
            # this workflow/event/branch and require the unique sender correlation
            # title. Never select the newest run by timestamp or list position.
            listing = requester("GET", runs_url, token)
            workflow_runs = listing.get("workflow_runs")
            if not isinstance(workflow_runs, list):
                raise SmokeError("github_workflow_runs_invalid_response")
            matches = [
                candidate
                for candidate in workflow_runs
                if _is_expected_receiver_metadata(
                    candidate,
                    expected_title=expected_title,
                    branch=branch,
                    workflow_file=workflow_file,
                    sender_run_id=sender_run_id,
                )
            ]
            if len(matches) > 1:
                raise SmokeError("ambiguous_receiver_run_match")
            if matches:
                receiver_run_id = matches[0]["id"]
                run_url = f"{root}/actions/runs/{receiver_run_id}"
                # Fetch the selected run directly before trusting its state.
                continue
            run = None
        else:
            try:
                run = requester("GET", run_url, token)
            except SmokeError as exc:
                # A just-created run can briefly be unavailable to the GET endpoint.
                if str(exc) != "github_api_http_404":
                    raise
                run = None

        if run is not None:
            if receiver_run_id is None or not _is_expected_receiver(
                run,
                receiver_run_id=receiver_run_id,
                expected_title=expected_title,
                branch=branch,
                workflow_file=workflow_file,
                sender_run_id=sender_run_id,
            ):
                raise SmokeError("dispatched_receiver_identity_mismatch")

            status = run.get("status")
            if status == "completed":
                conclusion = str(run.get("conclusion") or "unknown")
                if conclusion != "success":
                    raise SmokeError("receiver_run_failed")
                return ReceiverResult(
                    run_id=receiver_run_id,
                    run_number=int(run.get("run_number") or 0),
                    conclusion=conclusion,
                    display_title=expected_title,
                )
            if status not in {"queued", "in_progress", "waiting", "pending", "requested"}:
                raise SmokeError("receiver_run_unexpected_status")

        remaining = deadline - clock()
        if remaining <= 0:
            raise TimeoutError("receiver_run_timeout")
        sleep(min(float(poll_interval_seconds), remaining))



def main() -> int:
    try:
        result = dispatch_and_wait(
            repository=os.environ["GITHUB_REPOSITORY"],
            workflow_file=os.environ.get("GITHUB_WORKFLOW_FILE", "autopilot-dispatch-smoke.yml"),
            branch=os.environ.get("DEFAULT_BRANCH", "main"),
            sender_run_id=os.environ["GITHUB_RUN_ID"],
            token=os.environ["GITHUB_TOKEN"],
        )
    except KeyError:
        print("Smoke test stopped: required GitHub Actions context is unavailable.", file=sys.stderr)
        return 2
    except ValueError as exc:
        print(f"Smoke test stopped safely: {exc}.", file=sys.stderr)
        return 2
    except TimeoutError:
        print("Smoke test failed: receiver was not confirmed before the bounded timeout.", file=sys.stderr)
        return 4
    except SmokeError as exc:
        print(f"Smoke test failed safely: {exc}.", file=sys.stderr)
        return 5 if str(exc) in {
            "receiver_run_failed",
            "dispatched_receiver_identity_mismatch",
        } else 3

    print(
        f"PASS: GITHUB_TOKEN dispatched receiver run #{result.run_number} "
        f"(run ID {result.run_id}); receiver completed successfully."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
