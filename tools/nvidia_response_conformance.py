#!/usr/bin/env python3
"""Run a bounded, no-side-effect NVIDIA Nemotron response-contract probe.

This utility sends four small, static Chat Completions requests to the
configured NVIDIA endpoint. Any function tool in the response is inert and
is never executed. Logs and the GitHub step summary contain sanitized
telemetry only; raw model content, reasoning, tool arguments, credentials,
request headers, and provider error bodies are never emitted.

Exit codes:
  0: The conformance matrix completed and a sanitized report was written.
     This does NOT mean every response mode is compatible.
  2: Required configuration or local execution failed before a report could
     be completed.

The workflow using this file is manual-only and must be run from main by the
repository owner. A human must review the matrix before any runtime change.
"""

from __future__ import annotations

import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
from dataclasses import dataclass
from typing import Any

API_URL = "https://integrate.api.nvidia.com/v1/chat/completions"
STATUS_URL = "https://integrate.api.nvidia.com/v1/status/{request_id}"
MODEL = "nvidia/nemotron-3.5-super-vl-120b-a12b"
PROBE_ID = "dual-ai-studio-response-contract-v1"
MAX_TOKENS = 2048
REQUEST_TIMEOUT_SECONDS = 90
POLL_TIMEOUT_SECONDS = 15
POLL_ATTEMPTS = 4
POLL_INTERVAL_SECONDS = 3
USER_AGENT = "Dual-AI-Studio-Response-Contract-Probe/1.0"
REQUEST_ID_PATTERN = re.compile(r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}")

PROBE_SCHEMA: dict[str, Any] = {
    "type": "object",
    "additionalProperties": False,
    "properties": {
        "ok": {"type": "boolean"},
        "probe_id": {"type": "string", "enum": [PROBE_ID]},
    },
    "required": ["ok", "probe_id"],
}

PROBE_TOOL: dict[str, Any] = {
    "type": "function",
    "function": {
        "name": "probe_response_contract",
        "description": (
            "Return the inert response-contract marker. This function has no "
            "side effects and must not be executed by the model or harness."
        ),
        "parameters": PROBE_SCHEMA,
    },
}

SYSTEM_PROMPT = (
    "You are participating in a protocol-only conformance test. The only "
    "valid result is an object with ok=true and probe_id="
    f"{PROBE_ID!r}. If a function tool is available, request it exactly once. "
    "No tool will be executed. Do not include reasoning or prose in the result."
)
USER_PROMPT = (
    "Return the fixed probe marker with ok set to true and the exact probe_id "
    f"{PROBE_ID!r}. Do not perform any external action."
)


@dataclass(frozen=True)
class ProbeCase:
    name: str
    reasoning_effort: str
    include_tools: bool
    include_schema: bool
    include_legacy_thinking_flag: bool = False


CASES = (
    ProbeCase(
        name="runtime_like_tool_high",
        reasoning_effort="high",
        include_tools=True,
        include_schema=False,
        include_legacy_thinking_flag=True,
    ),
    ProbeCase(
        name="tool_low_reasoning",
        reasoning_effort="low",
        include_tools=True,
        include_schema=False,
        include_legacy_thinking_flag=True,
    ),
    ProbeCase(
        name="schema_only_low_reasoning",
        reasoning_effort="low",
        include_tools=False,
        include_schema=True,
    ),
    ProbeCase(
        name="combined_tool_and_schema_low_reasoning",
        reasoning_effort="low",
        include_tools=True,
        include_schema=True,
    ),
)


def build_request(case: ProbeCase) -> dict[str, Any]:
    """Build one fixed and bounded request for the selected matrix case."""
    body: dict[str, Any] = {
        "model": MODEL,
        "messages": [
            {"role": "system", "content": SYSTEM_PROMPT},
            {"role": "user", "content": USER_PROMPT},
        ],
        "max_tokens": MAX_TOKENS,
        "reasoning_effort": case.reasoning_effort,
        "stream": False,
        "seed": 42,
    }
    if case.include_legacy_thinking_flag:
        # Mirrors the extra flag in the current pinned runtime for comparison.
        body["chat_template_kwargs"] = {"enable_thinking": True}
    if case.include_tools:
        body["tools"] = [PROBE_TOOL]
        body["tool_choice"] = "required"
        body["parallel_tool_calls"] = False
    if case.include_schema:
        body["response_format"] = {
            "type": "json_schema",
            "json_schema": {
                "name": "dual_ai_studio_probe_response",
                "strict": True,
                "schema": PROBE_SCHEMA,
            },
        }
    return body


def _classify_json_error(raw: str) -> str:
    value = raw.lstrip()
    if not value:
        return "empty_payload"
    if value.startswith(chr(96) * 3):
        return "markdown_fence_candidate"
    if value.startswith("{'"):
        return "single_quoted_object_candidate"
    if value.startswith("{") or value.startswith("["):
        return "invalid_or_truncated_json"
    return "non_json_text"


def _parse_json_object(value: Any) -> tuple[dict[str, Any] | None, str, str | None, int | None]:
    if isinstance(value, dict):
        return value, "valid_object", None, None
    if not isinstance(value, str):
        return None, "wrong_payload_type", "non_string_payload", None
    try:
        parsed = json.loads(value)
    except json.JSONDecodeError as exc:
        return None, "invalid_json", _classify_json_error(value), exc.pos
    if not isinstance(parsed, dict):
        return None, "non_object_json", "json_root_not_object", None
    return parsed, "valid_object", None, None


def _schema_valid(value: dict[str, Any] | None) -> bool | None:
    if value is None:
        return None
    return (
        set(value) == {"ok", "probe_id"}
        and value.get("ok") is True
        and value.get("probe_id") == PROBE_ID
    )


def _safe_nonnegative_int(value: Any) -> int | None:
    """Return a numeric telemetry value only when it is a nonnegative integer."""
    if type(value) is int and value >= 0:
        return value
    return None


def _safe_finish_reason(value: Any) -> str:
    """Map provider-controlled finish reasons onto a fixed, safe vocabulary."""
    allowed = {"stop", "length", "tool_calls", "function_call", "content_filter"}
    if isinstance(value, str) and value in allowed:
        return value
    return "missing" if value is None else "other"


def _channel_parse(value: Any) -> tuple[dict[str, Any] | None, str, str | None, int | None, int | None]:
    if value is None:
        return None, "missing_payload", "missing_payload", None, None
    parsed, status, error_class, error_position = _parse_json_object(value)
    payload_chars = len(value) if isinstance(value, str) else None
    return parsed, status, error_class, error_position, payload_chars



def _parse_content_fallback(content: Any) -> tuple[dict[str, Any] | None, str, str | None, int | None, int | None]:
    """Mirror the trusted runtime's first-brace/last-brace content fallback."""
    if not isinstance(content, str) or not content:
        return None, "missing_payload", "missing_payload", None, None
    start = content.find("{")
    end = content.rfind("}")
    if start < 0 or end <= start:
        return None, "no_json_object_candidate", "missing_json_object", None, None
    return _channel_parse(content[start : end + 1])

def analyze_response(
    payload: dict[str, Any], case: ProbeCase, http_status: int = 200
) -> dict[str, Any]:
    """Analyze tool and content channels independently; never echo provider text."""
    choices = payload.get("choices")
    choice = choices[0] if isinstance(choices, list) and choices else {}
    if not isinstance(choice, dict):
        choice = {}
    message = choice.get("message")
    if not isinstance(message, dict):
        message = {}

    raw_tool_calls = message.get("tool_calls")
    tool_calls = raw_tool_calls if isinstance(raw_tool_calls, list) else []
    matching_calls = []
    for call in tool_calls:
        if not isinstance(call, dict):
            continue
        function = call.get("function")
        if isinstance(function, dict) and function.get("name") == "probe_response_contract":
            matching_calls.append(function)

    content = message.get("content")
    content_chars = len(content) if isinstance(content, str) else None
    content_value = content if isinstance(content, str) and content else None
    content_parsed, content_parse_status, content_error_class, content_error_position, content_payload_chars = _channel_parse(
        content_value
    )
    content_schema_valid = _schema_valid(content_parsed)
    fallback_parsed, fallback_parse_status, fallback_error_class, fallback_error_position, fallback_payload_chars = _parse_content_fallback(
        content_value
    )
    fallback_schema_valid = _schema_valid(fallback_parsed)

    tool_value = None
    if matching_calls:
        # Match the pinned runtime's first matching-call behavior. Cardinality
        # is still checked separately before declaring the tool contract valid.
        tool_value = matching_calls[0].get("arguments")
    tool_parsed, tool_parse_status, tool_error_class, tool_error_position, tool_payload_chars = _channel_parse(
        tool_value
    )
    tool_schema_valid = _schema_valid(tool_parsed)

    finish_reason = _safe_finish_reason(choice.get("finish_reason"))
    expected_tool_seen = bool(matching_calls)
    if not case.include_tools:
        tool_call_status = "unexpected_tool_call" if tool_calls else "not_requested"
    elif len(matching_calls) == 1:
        tool_call_status = "one_expected_tool"
    elif len(matching_calls) > 1:
        tool_call_status = "duplicate_expected_tool"
    elif tool_calls:
        tool_call_status = "wrong_tool_name"
    else:
        tool_call_status = "missing_expected_tool"

    # Mirror the pinned runtime's parser order: expected function arguments
    # first; if absent, parse a JSON object from message.content as fallback.
    if case.include_tools and matching_calls:
        selected_parsed = tool_parsed
        parser_source = "tool_arguments"
        parse_status = tool_parse_status
        parse_error_class = tool_error_class
        parse_error_position = tool_error_position
        schema_valid = tool_schema_valid
        payload_chars = tool_payload_chars
    elif case.include_tools and fallback_parsed is not None:
        selected_parsed = fallback_parsed
        parser_source = "message_content_fallback"
        parse_status = fallback_parse_status
        parse_error_class = fallback_error_class
        parse_error_position = fallback_error_position
        schema_valid = fallback_schema_valid
        payload_chars = fallback_payload_chars
    elif not case.include_tools and content_parsed is not None:
        selected_parsed = content_parsed
        parser_source = "message_content"
        parse_status = content_parse_status
        parse_error_class = content_error_class
        parse_error_position = content_error_position
        schema_valid = content_schema_valid
        payload_chars = content_payload_chars
    elif case.include_tools and tool_calls and content_value is None:
        selected_parsed = None
        parser_source = "missing_expected_tool"
        parse_status = "missing_payload"
        parse_error_class = "missing_tool_arguments"
        parse_error_position = None
        schema_valid = None
        payload_chars = None
    else:
        selected_parsed = None
        parser_source = "missing_content" if not case.include_tools else "no_parseable_channel"
        parse_status = content_parse_status if content_value is not None else "missing_payload"
        parse_error_class = content_error_class
        parse_error_position = content_error_position
        schema_valid = content_schema_valid
        payload_chars = content_payload_chars

    runtime_parser_valid = selected_parsed is not None
    native_tool_valid = (
        case.include_tools
        and len(matching_calls) == 1
        and tool_parse_status == "valid_object"
        and tool_schema_valid is True
    )
    content_channel_valid = content_parse_status == "valid_object" and content_schema_valid is True
    tool_channel_valid = native_tool_valid

    allowed_finish_reasons = {"stop", "tool_calls"} if case.include_tools else {"stop"}
    if finish_reason == "length":
        case_result = "truncated"
    elif not case.include_tools and tool_calls:
        case_result = "unexpected_tool_call"
    elif finish_reason not in allowed_finish_reasons:
        case_result = "unexpected_finish_reason"
    elif case.include_tools and case.include_schema:
        if tool_channel_valid and content_channel_valid:
            case_result = "both_channels_valid"
        elif tool_channel_valid:
            case_result = "tool_channel_valid"
        elif content_channel_valid and matching_calls:
            case_result = "schema_content_valid_tool_channel_invalid"
        elif content_channel_valid:
            case_result = "schema_content_valid_tool_missing"
        else:
            case_result = "incompatible_or_inconclusive"
    elif case.include_tools:
        if native_tool_valid:
            case_result = "native_tool_call_valid"
        elif parser_source == "tool_arguments" and runtime_parser_valid and schema_valid is True:
            case_result = "duplicate_tool_call_nonconformant"
        elif runtime_parser_valid and schema_valid is True:
            case_result = "runtime_content_fallback_only"
        else:
            case_result = "incompatible_or_inconclusive"
    elif tool_calls:
        case_result = "unexpected_tool_call"
    elif content_channel_valid:
        case_result = "schema_content_valid"
    else:
        case_result = "incompatible_or_inconclusive"

    usage = payload.get("usage")
    if not isinstance(usage, dict):
        usage = {}
    completion_details = usage.get("completion_tokens_details")
    if not isinstance(completion_details, dict):
        completion_details = {}

    status_value = http_status if type(http_status) is int and 100 <= http_status <= 599 else None
    safe_choice_count = _safe_nonnegative_int(len(choices)) if isinstance(choices, list) else 0

    return {
        "case": case.name,
        "request_mode": {
            "tools": case.include_tools,
            "strict_json_schema": case.include_schema,
            "reasoning_effort": case.reasoning_effort,
            "legacy_enable_thinking_flag": case.include_legacy_thinking_flag,
            "max_tokens": MAX_TOKENS,
        },
        "http_status": status_value,
        "finish_reason": finish_reason,
        "choice_count": safe_choice_count,
        "prompt_tokens": _safe_nonnegative_int(usage.get("prompt_tokens")),
        "completion_tokens": _safe_nonnegative_int(usage.get("completion_tokens")),
        "total_tokens": _safe_nonnegative_int(usage.get("total_tokens")),
        "reasoning_tokens": _safe_nonnegative_int(completion_details.get("reasoning_tokens")),
        "tool_call_count": len(tool_calls),
        "expected_tool_seen": expected_tool_seen,
        "tool_call_status": tool_call_status,
        "tool_arguments_parse_status": tool_parse_status,
        "tool_arguments_schema_valid": tool_schema_valid,
        "tool_arguments_chars": tool_payload_chars,
        "content_parse_status": content_parse_status,
        "content_schema_valid": content_schema_valid,
        "content_fallback_parse_status": fallback_parse_status,
        "content_fallback_schema_valid": fallback_schema_valid,
        "content_chars": content_chars,
        "parser_source": parser_source,
        "payload_chars": payload_chars,
        "parse_status": parse_status,
        "parse_error_class": parse_error_class,
        "parse_error_position": parse_error_position,
        "schema_valid": schema_valid,
        "runtime_parser_valid": runtime_parser_valid,
        "native_tool_contract_valid": bool(native_tool_valid),
        "case_result": case_result,
    }

def _safe_http_error_category(status: int) -> str:
    if status in (401, 403):
        return "authentication_or_permission_rejected"
    if status == 429:
        return "rate_limited"
    if status in (400, 404, 422):
        return "request_or_model_validation_rejected"
    if status >= 500:
        return "provider_server_error"
    return "http_error"


def _decode_json_response(raw: bytes) -> dict[str, Any]:
    value = json.loads(raw.decode("utf-8"))
    if not isinstance(value, dict):
        raise ValueError("response_root_not_object")
    return value


def _poll_pending(request_id: str, api_key: str) -> tuple[dict[str, Any] | None, int | None, str | None]:
    if not isinstance(request_id, str) or not REQUEST_ID_PATTERN.fullmatch(request_id):
        return None, 202, "invalid_pending_request_id"
    poll_url = STATUS_URL.format(request_id=request_id)
    for _ in range(POLL_ATTEMPTS):
        time.sleep(POLL_INTERVAL_SECONDS)
        request = urllib.request.Request(
            poll_url,
            method="GET",
            headers={
                "Authorization": f"Bearer {api_key}",
                "Accept": "application/json",
                "User-Agent": USER_AGENT,
            },
        )
        try:
            with urllib.request.urlopen(request, timeout=POLL_TIMEOUT_SECONDS) as response:
                if response.status == 200:
                    return _decode_json_response(response.read()), 200, None
                if response.status != 202:
                    return None, response.status, _safe_http_error_category(response.status)
        except urllib.error.HTTPError as exc:
            if exc.code in (429, 500, 502, 503, 504):
                continue
            return None, exc.code, _safe_http_error_category(exc.code)
        except (TimeoutError, urllib.error.URLError, OSError):
            continue
        except (UnicodeDecodeError, json.JSONDecodeError, ValueError):
            return None, 200, "invalid_provider_response_json"
    return None, 202, "pending_poll_timeout"


def send_request(case: ProbeCase, api_key: str) -> tuple[dict[str, Any] | None, int | None, str | None]:
    body = build_request(case)
    encoded = json.dumps(body, separators=(",", ":")).encode("utf-8")
    request = urllib.request.Request(
        API_URL,
        data=encoded,
        method="POST",
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
            "Accept": "application/json",
            "User-Agent": USER_AGENT,
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=REQUEST_TIMEOUT_SECONDS) as response:
            status = response.status
            raw_response_body = response.read()
            if status == 202:
                # The 202 body is documented as unknown and may be empty. The
                # NVCF-REQID response header is the primary polling identifier.
                # Parse an optional body only as a compatibility fallback.
                payload = {}
                if raw_response_body.strip():
                    try:
                        payload = _decode_json_response(raw_response_body)
                    except (UnicodeDecodeError, json.JSONDecodeError, ValueError):
                        payload = {}
                response_headers = getattr(response, "headers", None)
                header_request_id = (
                    response_headers.get("NVCF-REQID")
                    if hasattr(response_headers, "get")
                    else None
                )
                body_request_id = payload.get("requestId") or payload.get("request_id")
                request_id = next(
                    (
                        candidate
                        for candidate in (header_request_id, body_request_id)
                        if isinstance(candidate, str)
                        and REQUEST_ID_PATTERN.fullmatch(candidate)
                    ),
                    None,
                )
                if request_id is None:
                    has_candidate = bool(header_request_id or body_request_id)
                    category = (
                        "invalid_pending_request_id"
                        if has_candidate
                        else "pending_response_missing_request_id"
                    )
                    return None, 202, category
                return _poll_pending(request_id, api_key)
            if status != 200:
                return None, status, _safe_http_error_category(status)
            payload = _decode_json_response(raw_response_body)
            return payload, status, None
    except urllib.error.HTTPError as exc:
        return None, exc.code, _safe_http_error_category(exc.code)
    except (TimeoutError, urllib.error.URLError, OSError):
        return None, None, "network_or_timeout_error"
    except (UnicodeDecodeError, json.JSONDecodeError, ValueError):
        return None, None, "invalid_provider_response_json"


def _result_for_error(case: ProbeCase, status: int | None, category: str) -> dict[str, Any]:
    return {
        "case": case.name,
        "request_mode": {
            "tools": case.include_tools,
            "strict_json_schema": case.include_schema,
            "reasoning_effort": case.reasoning_effort,
            "legacy_enable_thinking_flag": case.include_legacy_thinking_flag,
            "max_tokens": MAX_TOKENS,
        },
        "http_status": status,
        "transport_error_class": category,
        "case_result": "incompatible_or_inconclusive",
    }


def render_summary(report: dict[str, Any]) -> str:
    lines = [
        "## NVIDIA response-contract conformance probe",
        "",
        "**Execution completed.** This report does not authorize a trusted-runtime change.",
        "",
        "| Case | HTTP | Finish | Reasoning tokens | Tool calls | Tool status | Parser | JSON | Schema | Result |",
        "|---|---:|---|---:|---:|---|---|---|---|---|",
    ]
    for item in report["results"]:
        lines.append(
            "| {case} | {http} | {finish} | {reasoning} | {tools} | {tool_status} | {source} | {parse} | {schema} | {result} |".format(
                case=item.get("case", "unknown"),
                http=item.get("http_status") if item.get("http_status") is not None else "n/a",
                finish=item.get("finish_reason", "missing"),
                reasoning=item.get("reasoning_tokens") if item.get("reasoning_tokens") is not None else "n/a",
                tools=item.get("tool_call_count") if item.get("tool_call_count") is not None else "n/a",
                tool_status=item.get("tool_call_status", item.get("transport_error_class", "n/a")),
                source=item.get("parser_source", "n/a"),
                parse=item.get("parse_status", "n/a"),
                schema=item.get("schema_valid", "n/a"),
                result=item.get("case_result", "n/a"),
            )
        )
    lines.extend(
        [
            "",
            "Tool-call and message-content channels are reported separately. A content fallback is not counted as native tool-call success.",
            "Only sanitized telemetry is shown. Raw prompts, reasoning, content, function arguments, response bodies, request headers, and credentials are not logged.",
            "The probe never executes a returned tool. Review HTTP failures, finish_reason=length, missing/duplicate tool calls, parser source, and schema results before proposing a runtime change.",
        ]
    )
    return "\n".join(lines) + "\n"

def main() -> int:
    api_key = os.environ.get("NVIDIA_API_KEY", "").strip()
    if not api_key:
        print("Required NVIDIA_API_KEY is unavailable; no request was sent.", file=sys.stderr)
        return 2

    report: dict[str, Any] = {
        "report_version": 1,
        "model": MODEL,
        "max_tokens_per_request": MAX_TOKENS,
        "request_count": len(CASES),
        "results": [],
        "interpretation": (
            "A completed matrix is diagnostic evidence only. It is not proof of full production compatibility and does not authorize a runtime change."
        ),
    }

    for case in CASES:
        payload, status, error_class = send_request(case, api_key)
        if payload is None:
            result = _result_for_error(case, status, error_class or "unknown_transport_error")
        else:
            result = analyze_response(payload, case, http_status=status or 200)
        report["results"].append(result)
        print(json.dumps(result, sort_keys=True, separators=(",", ":")))

    summary = render_summary(report)
    summary_path = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary_path:
        with open(summary_path, "a", encoding="utf-8") as handle:
            handle.write(summary)
    else:
        print(summary)

    # A completed matrix is a successful diagnostic run even when it shows a
    # compatibility failure; the report makes those failures explicit.
    print("Conformance matrix execution complete; runtime changes remain gated by review.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
