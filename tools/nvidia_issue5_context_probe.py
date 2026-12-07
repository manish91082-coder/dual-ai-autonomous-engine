#!/usr/bin/env python3
"""No-side-effect stress probe for the real Issue #5 task shape.

Compares the pinned runtime's high reasoning setting with low reasoning while
keeping model, tool schema, template flags, token cap, task brief and allowlist
constant. Returned tool arguments are parsed and validated but never executed,
persisted or printed. Only sanitized classifications and numeric telemetry are
reported. This is not an AUTO-AGENT mission iteration.
"""

from __future__ import annotations

import json
import os
import re
import sys
from typing import Any

from nvidia_production_tool_contract import (
    MAX_TOKENS,
    _call_nvidia,
    analyze_response,
    build_request_body,
)

SYSTEM_PROMPT = (
    "You are executing a bounded synthetic protocol stress test for the same "
    "read-only auditor task used by AUTO-ENG Issue #5. Call the native function "
    "propose_engineering_iteration exactly once. Return one JSON object strictly "
    "matching the function schema. Do not put JSON, Markdown or prose in "
    "message.content. Do not claim tests ran. The function is inert: the probe "
    "will never execute it, write files, or create commits. Use only the supplied "
    "three-path allowlist. Do not add properties or extra change items."
)

USER_PROMPT = (
    "MISSION GOAL: implement a deterministic, read-only, standard-library-only "
    "Python CLI that audits AUTO-AGENT mission state JSON records for schema "
    "defects, invalid or out-of-budget fields, incomplete completion evidence, "
    "and contradictions between later post_review_handoff facts and earlier "
    "last_review evidence. It must support a configurable runs directory, an "
    "optional single-issue filter, deterministic human-readable and JSON output, "
    "stable documented exit codes, no writes to inputs, no network, no subprocess, "
    "no shell, no secret loading, and no raw goal/context/model-report/review text "
    "in output.\n\n"
    "The seven acceptance criteria are: (1) standard-library-only read-only "
    "auditing; (2) configurable runs directory, issue filtering, deterministic "
    "text/JSON and stable documented exits; (3) schema/core-type validation, "
    "issue-directory consistency, 64-hex goal hash, safe allowlisted paths, "
    "iteration/model-call budgets 8 and 18, completion evidence checks; "
    "(4) detect DRAFT_PR_CREATED_AUTOMATICALLY handoff metadata and flag stale "
    "contradictory last_review wording; (5) tests must cover valid/malformed "
    "states, mismatch, hash/budgets, evidence, handoff regression, redaction and "
    "read-only behavior; (6) exactly three paths are allowed: "
    "tools/mission_state_audit.py, tests/__init__.py, "
    "tests/test_mission_state_audit.py; (7) secret-free verifier PASS, tests "
    "recorded, independent Nemotron Ultra review required before Draft PR.\n\n"
    "For this probe only, propose exactly ONE change item for "
    "tools/mission_state_audit.py. Defer test files. Source must be a complete, "
    "functional, concise CLI; standard library only; no execution of project "
    "code, subprocess, network, secrets, or file writes. Target a source payload "
    "of approximately 2500–4000 characters so the nested multiline string is "
    "materially larger than the earlier 1035-character control. Do not pad with "
    "comments or examples. Keep acceptance criteria statuses pending unless "
    "already verified by the probe itself, goal_complete=false, and use empty "
    "blockers plus concrete next_actions. The result is synthetic and is not "
    "submitted to Issue #5."
)


def build_probe_body(reasoning_effort: str) -> dict[str, Any]:
    body = build_request_body(
        system_prompt=SYSTEM_PROMPT,
        user_prompt=USER_PROMPT,
        reasoning_effort=reasoning_effort,
    )
    if body["max_tokens"] != MAX_TOKENS:
        raise RuntimeError("unexpected_token_budget")
    return body


def _safe_error(exc: Exception) -> str:
    value = str(exc)
    return value if re.fullmatch(r"(?:http_[0-9]{3}|[a-z_]+)", value) else type(exc).__name__


def main() -> int:
    api_key = os.environ.get("NVIDIA_API_KEY", "").strip()
    if not api_key:
        print(json.dumps({"probe": "issue5_context_stress", "status": "blocked", "reason": "missing_NVIDIA_API_KEY"}))
        return 2

    reports = []
    for effort in ("high", "low"):
        body = build_probe_body(effort)
        prompt_chars = sum(len(message["content"]) for message in body["messages"])
        case_name = f"issue5_context_{effort}"
        try:
            payload, status = _call_nvidia(api_key, body)
            report = analyze_response(payload, status, case_name=case_name)
        except Exception as exc:
            report = {
                "case": case_name,
                "case_result": "transport_or_provider_inconclusive",
                "http_status": None,
                "reasoning_effort": effort,
                "error_class": _safe_error(exc),
            }
        report["reasoning_effort"] = effort
        report["prompt_chars"] = prompt_chars
        report["max_tokens"] = MAX_TOKENS
        report["target_source_chars_min"] = 2500
        report["target_source_chars_met"] = (
            isinstance(report.get("first_content_chars"), int)
            and report["first_content_chars"] >= 2500
        )
        reports.append(report)
        print(json.dumps(report, sort_keys=True, separators=(",", ":")))

    summary_path = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary_path:
        with open(summary_path, "a", encoding="utf-8") as summary:
            summary.write("## Issue #5 task-shape serialization stress probe\n\n")
            summary.write("| Field | High reasoning | Low reasoning |\n|---|---:|---:|\n")
            keys = (
                "case_result", "http_status", "finish_reason",
                "tool_arguments_parse_status", "tool_arguments_prefix_shape",
                "json_error_position", "tool_schema_valid", "tool_arguments_chars",
                "message_content_chars", "content_fallback_parse_status",
                "content_fallback_prefix_shape", "content_fallback_error_position",
                "content_fallback_schema_valid", "first_content_chars",
                "prompt_tokens", "completion_tokens",
                "reasoning_tokens", "total_tokens", "target_source_chars_met",
            )
            for key in keys:
                high = reports[0].get(key, "n/a")
                low = reports[1].get(key, "n/a")
                summary.write(f"| {key} | {high} | {low} |\n")
            summary.write(
                "\nNo tool was executed and no arguments, prompts, source text, "
                "reasoning, credentials or provider response body were logged. "
                "This diagnostic does not consume a Mission #5 iteration.\n"
            )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
