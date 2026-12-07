#!/usr/bin/env python3
"""Compare the exact production Nemotron tool schema with strict JSON-schema mode.

Two low-reasoning, no-side-effect calls use the same pinned model, prompt,
production tool definition, token limit and inference controls. The only
difference is the additional response_format JSON-schema request field.

Model tool arguments are validated only. They are never executed, persisted,
or printed. Output includes only sanitized classifications and numeric usage.
"""
from __future__ import annotations

import json
import os
import re
import sys
from typing import Any, Callable

from nvidia_production_tool_contract import (
    MODEL,
    TOOL_SCHEMA,
    _call_nvidia,
    analyze_response,
    build_request_body,
)

PROBE_ID = "dual-ai-production-schema-compatibility-v1"
SCHEMA_NAME = "dual_ai_studio_production_iteration"

SYSTEM_PROMPT = (
    "You are participating in a protocol-only conformance test. Call the "
    "propose_engineering_iteration function exactly once. Return one JSON "
    "object strictly matching the supplied production schema. Do not write "
    "JSON, Markdown, or prose in message.content. Do not claim tests ran. "
    "The function is inert and will never be executed."
)
USER_PROMPT = (
    "Return a synthetic, compact implementation proposal for a read-only "
    "Python mission metadata auditor. Include exactly one change item at "
    "tools/mission_state_audit.py. Use only the supplied allowlist. Include "
    "all six required top-level fields, one acceptance criterion with status "
    "pending and evidence that this is a protocol test, goal_complete=false, "
    "an empty blockers array, and one next_action. Do not execute anything."
)


def build_probe_cases() -> dict[str, dict[str, Any]]:
    """Build paired requests whose only difference is response_format."""
    baseline = build_request_body(
        system_prompt=SYSTEM_PROMPT,
        user_prompt=USER_PROMPT,
        reasoning_effort="low",
    )
    candidate = json.loads(json.dumps(baseline))
    candidate["response_format"] = {
        "type": "json_schema",
        "json_schema": {
            "name": SCHEMA_NAME,
            "strict": True,
            "schema": TOOL_SCHEMA,
        },
    }
    return {
        "production_tool_only_low": baseline,
        "production_tool_plus_strict_schema_low": candidate,
    }


def safe_error_class(exc: Exception) -> str:
    """Keep fixed HTTP labels; never echo provider text or response bodies."""
    value = str(exc)
    if re.fullmatch(r"http_[0-9]{3}|[a-z_]+", value):
        return value
    return type(exc).__name__


def analyze_case(
    payload: dict[str, Any],
    http_status: int,
    case_name: str,
    response_format_requested: bool,
) -> dict[str, Any]:
    report = analyze_response(payload, http_status, case_name)
    report["response_format_requested"] = response_format_requested
    report["schema_name"] = SCHEMA_NAME if response_format_requested else None
    report["model"] = MODEL
    report["reasoning_effort"] = "low"
    return report


def run_probe(
    api_key: str,
    call: Callable[[str, dict[str, Any]], tuple[dict[str, Any], int]] = _call_nvidia,
) -> list[dict[str, Any]]:
    cases = build_probe_cases()
    baseline = cases["production_tool_only_low"]
    candidate = cases["production_tool_plus_strict_schema_low"]

    expected = json.loads(json.dumps(baseline))
    expected["response_format"] = candidate["response_format"]
    if expected != candidate:
        raise RuntimeError("probe_request_parity_invalid")
    if candidate["response_format"]["json_schema"]["schema"] != TOOL_SCHEMA:
        raise RuntimeError("probe_schema_parity_invalid")
    if baseline.get("model") != MODEL or candidate.get("model") != MODEL:
        raise RuntimeError("probe_model_parity_invalid")

    reports: list[dict[str, Any]] = []
    for name, body in cases.items():
        requested = "response_format" in body
        try:
            payload, status = call(api_key, body)
            report = analyze_case(payload, status, name, requested)
        except Exception as exc:
            report = {
                "case": name,
                "case_result": "transport_or_provider_inconclusive",
                "http_status": None,
                "error_class": safe_error_class(exc),
                "response_format_requested": requested,
                "schema_name": SCHEMA_NAME if requested else None,
                "model": MODEL,
                "reasoning_effort": "low",
            }
        reports.append(report)
    return reports


def _write_summary(reports: list[dict[str, Any]]) -> None:
    summary_path = os.environ.get("GITHUB_STEP_SUMMARY")
    if not summary_path:
        return
    fields = (
        "case_result",
        "http_status",
        "finish_reason",
        "tool_call_count",
        "expected_tool_count",
        "tool_arguments_parse_status",
        "tool_arguments_prefix_shape",
        "tool_schema_valid",
        "native_tool_contract_valid",
        "content_fallback_parse_status",
        "content_fallback_prefix_shape",
        "content_fallback_schema_valid",
        "message_content_chars",
        "tool_arguments_chars",
        "prompt_tokens",
        "completion_tokens",
        "reasoning_tokens",
        "total_tokens",
        "error_class",
    )
    with open(summary_path, "a", encoding="utf-8") as summary:
        summary.write("## Production-shaped JSON-schema compatibility probe\n\n")
        summary.write(
            "| Telemetry | Tool only (low) | Tool + strict schema (low) |\n"
            "|---|---:|---:|\n"
        )
        for field in fields:
            values = [report.get(field, "n/a") for report in reports]
            summary.write(f"| {field} | {values[0]} | {values[1]} |\n")
        summary.write(
            "\nBoth requests use the exact production tool schema. The only request "
            "difference is the response_format field. Tool arguments are never "
            "executed. No raw prompts, response content, arguments, reasoning, "
            "credentials or provider error bodies are emitted. This diagnostic "
            "does not authorize a runtime change.\n"
        )


def main() -> int:
    api_key = os.environ.get("NVIDIA_API_KEY", "").strip()
    if not api_key:
        print(json.dumps({
            "probe": PROBE_ID,
            "status": "blocked",
            "reason": "missing_NVIDIA_API_KEY",
        }, sort_keys=True))
        return 2
    try:
        reports = run_probe(api_key)
    except Exception as exc:
        print(json.dumps({
            "probe": PROBE_ID,
            "status": "incomplete",
            "reason": safe_error_class(exc),
        }, sort_keys=True))
        return 2

    print(json.dumps({
        "probe": PROBE_ID,
        "status": "completed",
        "case_count": len(reports),
        "reports": reports,
    }, sort_keys=True, separators=(",", ":")))
    _write_summary(reports)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
