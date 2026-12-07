#!/usr/bin/env python3
"""Bounded NVIDIA probe using the exact AUTO-AGENT implementation tool schema.

This sends one synthetic, side-effect-free tool-call request to the configured
Nemotron endpoint. It mirrors the primary model request options and dynamic
allowlisted propose_engineering_iteration schema. Tool arguments are never
executed, stored, or printed. Only fixed-vocabulary telemetry is emitted.

Exit codes:
  0: A sanitized report was produced (inspect native_tool_contract_valid).
  2: Configuration, transport, or protocol execution could not be completed.
"""

from __future__ import annotations

import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
from typing import Any

API_URL = "https://integrate.api.nvidia.com/v1/chat/completions"
STATUS_URL = "https://integrate.api.nvidia.com/v1/status/{}"
MODEL = "nvidia/nemotron-3.5-super-vl-120b-a12b"
MAX_TOKENS = 12000
ALLOWED_PATHS = [
    "tools/mission_state_audit.py",
    "tests/__init__.py",
    "tests/test_mission_state_audit.py",
]
EXPECTED_NAME = "propose_engineering_iteration"
SAFE_FINISH_REASONS = {"stop", "length", "tool_calls", "function_call", "content_filter"}

TOOL_SCHEMA: dict[str, Any] = {
    "type": "object",
    "additionalProperties": False,
    "required": ["summary", "changes", "acceptance_criteria", "goal_complete", "blockers", "next_actions"],
    "properties": {
        "summary": {"type": "string"},
        "changes": {
            "type": "array",
            "maxItems": len(ALLOWED_PATHS),
            "items": {
                "type": "object",
                "additionalProperties": False,
                "required": ["path", "content", "reason"],
                "properties": {
                    "path": {"type": "string", "enum": ALLOWED_PATHS},
                    "content": {"type": "string"},
                    "reason": {"type": "string"},
                },
            },
        },
        "acceptance_criteria": {
            "type": "array",
            "items": {
                "type": "object",
                "additionalProperties": False,
                "required": ["criterion", "status", "evidence"],
                "properties": {
                    "criterion": {"type": "string"},
                    "status": {"type": "string", "enum": ["pending", "verified", "blocked"]},
                    "evidence": {"type": "string"},
                },
            },
        },
        "goal_complete": {"type": "boolean"},
        "blockers": {"type": "array", "items": {"type": "string"}},
        "next_actions": {"type": "array", "items": {"type": "string"}},
    },
}

TOOL = {
    "type": "function",
    "function": {
        "name": EXPECTED_NAME,
        "description": (
            "Return one bounded engineering iteration. Include complete replacement "
            "contents only for files that should change. Do not claim completion "
            "without evidence. Only paths in the supplied allowlist are permitted."
        ),
        "parameters": TOOL_SCHEMA,
    },
}

SYSTEM_PROMPT = (
    "You are participating in a bounded protocol-conformance probe. Use the single "
    "propose_engineering_iteration function exactly once. Its arguments must be one "
    "JSON object that strictly matches the supplied parameters schema. Do not write "
    "JSON, Markdown, or prose into message.content. Do not claim tests ran. The tool "
    "will not be executed and no file will be changed."
)
USER_PROMPT = (
    "Return a synthetic but complete implementation proposal for the read-only "
    "mission-state auditor task. Include exactly one change item at "
    "tools/mission_state_audit.py. Make its content a compact, functional, "
    "standard-library-only Python CLI with a main() function, argparse, pathlib, "
    "JSON parsing, stable exit code, and no network, subprocess, shell, secrets, "
    "or input-file writes. Use the three-path allowlist exactly as supplied. "
    "Include all six required top-level fields, two acceptance_criteria records "
    "with status pending and truthful evidence that this is only a protocol probe, "
    "goal_complete=false, and string arrays for blockers and next_actions. "
    "Keep the generated source around 700 to 1400 characters so this tests a "
    "multiline code string in nested tool arguments, not just a tiny marker."
)


def build_request_body(
    system_prompt: str = SYSTEM_PROMPT,
    user_prompt: str = USER_PROMPT,
    reasoning_effort: str = "high",
) -> dict[str, Any]:
    """Mirror the runtime envelope, allowing bounded diagnostic prompt/mode overrides."""
    if reasoning_effort not in {"high", "low"}:
        raise ValueError("unsupported_reasoning_effort")
    return {
        "model": MODEL,
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_prompt},
        ],
        "temperature": 1.0,
        "top_p": 0.95,
        "stream": False,
        "chat_template_kwargs": {
            "enable_thinking": True,
            "force_nonempty_content": True,
        },
        "reasoning_effort": reasoning_effort,
        "tools": [TOOL],
        "tool_choice": "required",
        "parallel_tool_calls": False,
        "max_tokens": MAX_TOKENS,
    }


def _is_string_list(value: Any) -> bool:
    return isinstance(value, list) and all(isinstance(item, str) for item in value)


def validate_arguments(value: Any) -> bool:
    """Validate the same exact key/type/allowlist contract used by the runtime."""
    if not isinstance(value, dict):
        return False
    expected = {"summary", "changes", "acceptance_criteria", "goal_complete", "blockers", "next_actions"}
    if set(value) != expected:
        return False
    if not isinstance(value["summary"], str) or not isinstance(value["goal_complete"], bool):
        return False
    changes = value["changes"]
    if not isinstance(changes, list) or len(changes) > len(ALLOWED_PATHS):
        return False
    for change in changes:
        if not isinstance(change, dict) or set(change) != {"path", "content", "reason"}:
            return False
        if not isinstance(change["path"], str) or change["path"] not in ALLOWED_PATHS:
            return False
        if not isinstance(change["content"], str) or not isinstance(change["reason"], str):
            return False
    criteria = value["acceptance_criteria"]
    if not isinstance(criteria, list):
        return False
    for item in criteria:
        if not isinstance(item, dict) or set(item) != {"criterion", "status", "evidence"}:
            return False
        if not isinstance(item["criterion"], str) or not isinstance(item["evidence"], str):
            return False
        if not isinstance(item["status"], str) or item["status"] not in {"pending", "verified", "blocked"}:
            return False
    return _is_string_list(value["blockers"]) and _is_string_list(value["next_actions"])


def _safe_nonnegative_int(value: Any) -> int | None:
    return value if type(value) is int and value >= 0 else None


def _classify_prefix(value: Any) -> str:
    if not isinstance(value, str):
        return "not_string"
    prefix = value[:3]
    if prefix[:1] == "{" and prefix[1:2] == '"':
        return "json_object_prefix"
    if prefix[:1] == "{" and (
        prefix[1:2] == "'" or (prefix[1:2] == " " and prefix[2:3] == "'")
    ):
        return "python_dict_like_prefix"
    if len(prefix) >= 3 and all(ord(char) == 96 for char in prefix[:3]):
        return "markdown_fence_prefix"
    if value and ord(value[0]) == 0xFEFF:
        return "bom_prefix"
    if value[:1].isspace():
        return "leading_whitespace"
    return "other"


def analyze_response(
    payload: dict[str, Any],
    http_status: int = 200,
    case_name: str = "production_issue5_tool_contract",
) -> dict[str, Any]:
    """Return only allowlisted telemetry; never return provider text or arguments."""
    choices = payload.get("choices")
    choice = choices[0] if isinstance(choices, list) and choices else {}
    if not isinstance(choice, dict):
        choice = {}
    message = choice.get("message")
    if not isinstance(message, dict):
        message = {}
    raw_content = message.get("content")
    message_content_chars = len(raw_content) if isinstance(raw_content, str) else None
    content_candidate = None
    content_fallback_status = "missing_payload"
    content_fallback_error_position = None
    content_fallback_error_line = None
    content_fallback_error_column = None
    content_parsed = None
    if isinstance(raw_content, str):
        start = raw_content.find("{")
        end = raw_content.rfind("}")
        content_candidate = (
            raw_content[start:end + 1]
            if start >= 0 and end >= start
            else raw_content
        )
        try:
            content_parsed = json.loads(content_candidate)
            content_fallback_status = (
                "valid_object" if isinstance(content_parsed, dict) else "non_object_json"
            )
        except json.JSONDecodeError as exc:
            content_fallback_status = "invalid_json"
            content_fallback_error_position = exc.pos
            content_fallback_error_line = exc.lineno
            content_fallback_error_column = exc.colno
    content_schema_valid = validate_arguments(content_parsed)
    raw_calls = message.get("tool_calls")
    calls = raw_calls if isinstance(raw_calls, list) else []
    matching = []
    for call in calls:
        if not isinstance(call, dict):
            continue
        function = call.get("function")
        if isinstance(function, dict) and function.get("name") == EXPECTED_NAME:
            matching.append(function)
    raw_arguments = matching[0].get("arguments") if matching else None
    argument_chars = len(raw_arguments) if isinstance(raw_arguments, str) else None
    parsed = None
    parse_status = "missing_payload"
    parse_error_position = None
    parse_error_line = None
    parse_error_column = None
    if isinstance(raw_arguments, dict):
        parsed, parse_status = raw_arguments, "valid_object"
    elif isinstance(raw_arguments, str):
        try:
            parsed = json.loads(raw_arguments)
            parse_status = "valid_object" if isinstance(parsed, dict) else "non_object_json"
        except json.JSONDecodeError as exc:
            parse_status = "invalid_json"
            parse_error_position = exc.pos
            parse_error_line = exc.lineno
            parse_error_column = exc.colno
    schema_valid = validate_arguments(parsed)
    reason = choice.get("finish_reason")
    finish_reason = reason if isinstance(reason, str) and reason in SAFE_FINISH_REASONS else ("missing" if reason is None else "other")
    if finish_reason == "length":
        case_result = "truncated"
    elif len(matching) != 1:
        case_result = "missing_or_duplicate_expected_tool"
    elif parse_status != "valid_object":
        case_result = "invalid_tool_arguments"
    elif not schema_valid:
        case_result = "tool_schema_invalid"
    elif finish_reason != "tool_calls":
        case_result = "unexpected_finish_reason"
    else:
        case_result = "native_tool_contract_valid"
    usage = payload.get("usage")
    if not isinstance(usage, dict):
        usage = {}
    changes = parsed.get("changes") if isinstance(parsed, dict) else None
    first_content = changes[0].get("content") if isinstance(changes, list) and changes and isinstance(changes[0], dict) else None
    prefix_shape = _classify_prefix(raw_arguments)
    content_prefix_shape = _classify_prefix(content_candidate)
    return {
        "case": case_name,
        "case_result": case_result,
        "http_status": http_status,
        "finish_reason": finish_reason,
        "tool_call_count": len(calls),
        "expected_tool_count": len(matching),
        "tool_arguments_parse_status": parse_status,
        "tool_arguments_prefix_shape": prefix_shape,
        "message_content_chars": message_content_chars,
        "content_fallback_parse_status": content_fallback_status,
        "content_fallback_prefix_shape": content_prefix_shape,
        "content_fallback_error_position": content_fallback_error_position,
        "content_fallback_error_line": content_fallback_error_line,
        "content_fallback_error_column": content_fallback_error_column,
        "content_fallback_schema_valid": content_schema_valid,
        "json_error_position": parse_error_position,
        "json_error_line": parse_error_line,
        "json_error_column": parse_error_column,
        "tool_schema_valid": schema_valid,
        "native_tool_contract_valid": case_result == "native_tool_contract_valid",
        "tool_arguments_chars": argument_chars,
        "change_item_count": len(changes) if isinstance(changes, list) else None,
        "first_content_chars": len(first_content) if isinstance(first_content, str) else None,
        "acceptance_criteria_count": len(parsed["acceptance_criteria"]) if isinstance(parsed, dict) and isinstance(parsed.get("acceptance_criteria"), list) else None,
        "prompt_tokens": _safe_nonnegative_int(usage.get("prompt_tokens")),
        "completion_tokens": _safe_nonnegative_int(usage.get("completion_tokens")),
        "reasoning_tokens": _safe_nonnegative_int((usage.get("completion_tokens_details") or {}).get("reasoning_tokens")) if isinstance(usage.get("completion_tokens_details"), dict) else None,
        "total_tokens": _safe_nonnegative_int(usage.get("total_tokens")),
    }


def _decode_response(raw: bytes) -> dict[str, Any]:
    payload = json.loads(raw.decode("utf-8"))
    if not isinstance(payload, dict):
        raise RuntimeError("provider_response_not_object")
    return payload


def _poll_request(request_id: str, api_key: str) -> dict[str, Any]:
    if not re.fullmatch(r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}", request_id):
        raise RuntimeError("invalid_pending_request_id")
    for _ in range(5):
        time.sleep(3)
        request = urllib.request.Request(
            STATUS_URL.format(request_id),
            method="GET",
            headers={"Authorization": f"Bearer {api_key}", "Accept": "application/json"},
        )
        try:
            with urllib.request.urlopen(request, timeout=30) as response:
                if response.status == 200:
                    return _decode_response(response.read())
        except urllib.error.HTTPError as exc:
            if exc.code not in {202, 429, 500, 502, 503, 504}:
                raise RuntimeError("status_poll_http_error") from None
    raise RuntimeError("pending_request_timeout")


def _call_nvidia(api_key: str, request_body: dict[str, Any] | None = None) -> tuple[dict[str, Any], int]:
    selected_body = request_body if request_body is not None else build_request_body()
    body = json.dumps(selected_body, ensure_ascii=False).encode("utf-8")
    request = urllib.request.Request(
        API_URL,
        data=body,
        method="POST",
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
            "Accept": "application/json",
            "User-Agent": "Dual-AI-Studio-Production-Tool-Contract-Probe/1.0",
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=150) as response:
            status = response.status
            raw = response.read()
            if status == 200:
                return _decode_response(raw), status
            if status == 202:
                request_id = response.headers.get("NVCF-REQID")
                if not request_id:
                    pending = _decode_response(raw)
                    request_id = pending.get("requestId") or pending.get("request_id")
                if not isinstance(request_id, str):
                    raise RuntimeError("pending_request_id_missing")
                return _poll_request(request_id, api_key), 200
            raise RuntimeError("unexpected_http_status")
    except urllib.error.HTTPError as exc:
        raise RuntimeError(f"http_{exc.code}") from None
    except (TimeoutError, urllib.error.URLError):
        raise RuntimeError("network_or_timeout_error") from None


def main() -> int:
    api_key = os.environ.get("NVIDIA_API_KEY", "").strip()
    if not api_key:
        print(json.dumps({"probe": "production_issue5_tool_contract", "status": "blocked", "reason": "missing_NVIDIA_API_KEY"}))
        return 2
    try:
        payload, status = _call_nvidia(api_key)
        report = analyze_response(payload, status)
    except Exception as exc:
        reason = str(exc) if re.fullmatch(r"(?:http_[0-9]{3}|[a-z_]+)", str(exc)) else type(exc).__name__
        print(json.dumps({"probe": "production_issue5_tool_contract", "status": "incomplete", "reason": reason}, sort_keys=True))
        return 2
    print(json.dumps(report, sort_keys=True))
    summary_path = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary_path:
        with open(summary_path, "a", encoding="utf-8") as summary:
            summary.write("## Production-shaped NVIDIA tool contract probe\n\n")
            summary.write("| Field | Result |\n|---|---|\n")
            for key in ("case_result", "http_status", "finish_reason", "tool_call_count", "tool_arguments_parse_status", "tool_schema_valid", "tool_arguments_chars", "first_content_chars", "prompt_tokens", "completion_tokens", "reasoning_tokens", "total_tokens"):
                summary.write(f"| {key} | {report.get(key)} |\n")
            summary.write("\nThe probe does not execute tool calls or write project files. A completed probe is not automatically a contract pass.\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
