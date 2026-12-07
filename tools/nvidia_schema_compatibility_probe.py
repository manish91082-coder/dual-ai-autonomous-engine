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
    ALLOWED_PATHS,
    EXPECTED_NAME,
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



def schema_shape_signature(payload: dict[str, Any]) -> dict[str, Any]:
    """Classify the production tool object shape without exposing any values."""
    choices = payload.get("choices")
    choice = choices[0] if isinstance(choices, list) and choices else {}
    message = choice.get("message") if isinstance(choice, dict) else {}
    if not isinstance(message, dict):
        message = {}
    calls = message.get("tool_calls")
    calls = calls if isinstance(calls, list) else []
    matching = []
    for call in calls:
        if not isinstance(call, dict):
            continue
        function = call.get("function")
        if isinstance(function, dict) and function.get("name") == EXPECTED_NAME:
            matching.append(function)

    parsed: Any = None
    parse_status = "missing_expected_tool"
    error_position = None
    if matching:
        raw = matching[0].get("arguments")
        if isinstance(raw, dict):
            parsed = raw
            parse_status = "valid_object"
        elif isinstance(raw, str):
            try:
                parsed = json.loads(raw)
                parse_status = "valid_object" if isinstance(parsed, dict) else "non_object_json"
            except json.JSONDecodeError as exc:
                parse_status = "invalid_json"
                error_position = exc.pos
        else:
            parse_status = "wrong_payload_type"

    if not isinstance(parsed, dict):
        return {
            "tool_argument_object_parse_status": parse_status,
            "tool_argument_json_error_position": error_position,
            "required_field_presence_mask": None,
            "extra_top_level_field_count": None,
            "summary_is_string": None,
            "changes_is_list": None,
            "change_count": None,
            "change_items_are_objects": None,
            "change_items_have_exact_keys": None,
            "change_paths_are_allowlisted": None,
            "change_contents_are_strings": None,
            "change_reasons_are_strings": None,
            "acceptance_criteria_is_list": None,
            "acceptance_criteria_items_are_valid": None,
            "goal_complete_is_boolean": None,
            "blockers_are_string_list": None,
            "next_actions_are_string_list": None,
        }

    required = list(TOOL_SCHEMA["required"])
    present = [key in parsed for key in required]
    changes = parsed.get("changes")
    criteria = parsed.get("acceptance_criteria")
    changes_is_list = isinstance(changes, list)
    criteria_is_list = isinstance(criteria, list)
    change_items = changes if changes_is_list else []
    criterion_items = criteria if criteria_is_list else []

    changes_are_objects = all(isinstance(item, dict) for item in change_items)
    changes_are_objects = changes_are_objects and changes_is_list
    exact_change_keys = all(
        isinstance(item, dict) and set(item) == {"path", "content", "reason"}
        for item in change_items
    )
    paths_allowlisted = all(
        isinstance(item, dict) and isinstance(item.get("path"), str)
        and item.get("path") in ALLOWED_PATHS
        for item in change_items
    )
    contents_are_strings = all(
        isinstance(item, dict) and isinstance(item.get("content"), str)
        for item in change_items
    )
    reasons_are_strings = all(
        isinstance(item, dict) and isinstance(item.get("reason"), str)
        for item in change_items
    )
    criteria_valid = all(
        isinstance(item, dict)
        and set(item) == {"criterion", "status", "evidence"}
        and isinstance(item.get("criterion"), str)
        and isinstance(item.get("status"), str)
        and item.get("status") in {"pending", "verified", "blocked"}
        and isinstance(item.get("evidence"), str)
        for item in criterion_items
    )
    criteria_valid = criteria_valid and criteria_is_list

    blockers = parsed.get("blockers")
    next_actions = parsed.get("next_actions")
    return {
        "tool_argument_object_parse_status": parse_status,
        "tool_argument_json_error_position": error_position,
        "required_field_presence_mask": "".join("1" if value else "0" for value in present),
        "extra_top_level_field_count": len(set(parsed) - set(required)),
        "summary_is_string": isinstance(parsed.get("summary"), str),
        "changes_is_list": changes_is_list,
        "change_count": len(change_items) if changes_is_list else None,
        "change_items_are_objects": changes_are_objects,
        "change_items_have_exact_keys": exact_change_keys,
        "change_paths_are_allowlisted": paths_allowlisted,
        "change_contents_are_strings": contents_are_strings,
        "change_reasons_are_strings": reasons_are_strings,
        "acceptance_criteria_is_list": criteria_is_list,
        "acceptance_criteria_items_are_valid": criteria_valid,
        "goal_complete_is_boolean": isinstance(parsed.get("goal_complete"), bool),
        "blockers_are_string_list": isinstance(blockers, list) and all(isinstance(item, str) for item in blockers),
        "next_actions_are_string_list": isinstance(next_actions, list) and all(isinstance(item, str) for item in next_actions),
    }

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
            report["schema_shape"] = schema_shape_signature(payload)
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
    shape_fields = (
        "required_field_presence_mask",
        "extra_top_level_field_count",
        "summary_is_string",
        "changes_is_list",
        "change_count",
        "change_items_are_objects",
        "change_items_have_exact_keys",
        "change_paths_are_allowlisted",
        "change_contents_are_strings",
        "change_reasons_are_strings",
        "acceptance_criteria_is_list",
        "acceptance_criteria_items_are_valid",
        "goal_complete_is_boolean",
        "blockers_are_string_list",
        "next_actions_are_string_list",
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
        summary.write("\n### Redacted schema-shape signature\n\n")
        summary.write("| Shape flag | Tool only | Tool + strict schema |\n|---|---:|---:|\n")
        for field in shape_fields:
            values = [report.get("schema_shape", {}).get(field, "n/a") for report in reports]
            summary.write(f"| {field} | {values[0]} | {values[1]} |\n")
        summary.write(
            "\nBoth requests use the exact production tool schema. The only request "
            "difference is the response_format field. Tool arguments are never "
            "executed. No raw prompts, response content, arguments, paths, source text, "
            "reasoning, credentials or provider error bodies are emitted. This diagnostic "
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
