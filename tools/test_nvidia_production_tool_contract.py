import json
import os
import unittest

try:
    from engine import orchestrator as pinned_runtime
except ImportError:
    if os.environ.get("GITHUB_ACTIONS") == "true":
        raise
    pinned_runtime = None

from nvidia_production_tool_contract import (
    ALLOWED_PATHS,
    EXPECTED_NAME,
    MODEL,
    TOOL_SCHEMA,
    analyze_response,
    build_request_body,
    validate_arguments,
)


def valid_arguments():
    return {
        "summary": "bounded synthetic probe",
        "changes": [{
            "path": ALLOWED_PATHS[0],
            "content": "from pathlib import Path\nimport argparse\n\ndef main():\n    return 0\n\nif __name__ == '__main__':\n    raise SystemExit(main())\n",
            "reason": "Exercise a multiline source string without writing or executing it.",
        }],
        "acceptance_criteria": [
            {"criterion": "Uses only the standard library.", "status": "pending", "evidence": "Not executed in this protocol probe."},
            {"criterion": "Does not write to input files.", "status": "pending", "evidence": "Not executed in this protocol probe."},
        ],
        "goal_complete": False,
        "blockers": [],
        "next_actions": ["Review sanitized protocol telemetry."],
    }


class PinnedRuntimeParityTests(unittest.TestCase):
    def test_exact_propose_tool_schema_matches_pinned_runtime_builder(self):
        if pinned_runtime is None:
            self.skipTest("Pinned runtime is loaded by the trusted CI reconstruction step.")
        runtime_tools = pinned_runtime.changes_tool(ALLOWED_PATHS)
        self.assertEqual(len(runtime_tools), 1)
        function = runtime_tools[0]["function"]
        self.assertEqual(function["name"], EXPECTED_NAME)
        self.assertEqual(function["parameters"], TOOL_SCHEMA)

    def test_primary_model_request_controls_match_pinned_runtime(self):
        if pinned_runtime is None:
            self.skipTest("Pinned runtime is loaded by the trusted CI reconstruction step.")
        options = pinned_runtime.model_request_options(MODEL)
        self.assertEqual(options["temperature"], 1.0)
        self.assertEqual(options["top_p"], 0.95)
        self.assertIs(options["stream"], False)
        self.assertEqual(
            options["chat_template_kwargs"],
            {"enable_thinking": True, "force_nonempty_content": True},
        )
        self.assertEqual(options["reasoning_effort"], "high")


class ProductionRequestTests(unittest.TestCase):
    def test_body_mirrors_primary_runtime_settings_and_exact_tool_shape(self):
        body = build_request_body()
        self.assertEqual(body["model"], MODEL)
        self.assertEqual(body["tool_choice"], "required")
        self.assertFalse(body["parallel_tool_calls"])
        self.assertEqual(body["max_tokens"], 12000)
        self.assertEqual(body["reasoning_effort"], "high")
        self.assertEqual(
            body["chat_template_kwargs"],
            {"enable_thinking": True, "force_nonempty_content": True},
        )
        self.assertEqual(body["tools"][0]["function"]["name"], EXPECTED_NAME)
        self.assertEqual(body["tools"][0]["function"]["parameters"], TOOL_SCHEMA)
        self.assertNotIn("response_format", body)

    def test_schema_matches_runtime_required_top_level_and_nested_fields(self):
        self.assertEqual(
            TOOL_SCHEMA["required"],
            ["summary", "changes", "acceptance_criteria", "goal_complete", "blockers", "next_actions"],
        )
        self.assertFalse(TOOL_SCHEMA["additionalProperties"])
        change = TOOL_SCHEMA["properties"]["changes"]["items"]
        self.assertFalse(change["additionalProperties"])
        self.assertEqual(change["required"], ["path", "content", "reason"])
        criteria = TOOL_SCHEMA["properties"]["acceptance_criteria"]["items"]
        self.assertFalse(criteria["additionalProperties"])
        self.assertEqual(criteria["required"], ["criterion", "status", "evidence"])


class ProductionResponseTests(unittest.TestCase):
    def test_accepts_complete_runtime_shaped_object(self):
        self.assertTrue(validate_arguments(valid_arguments()))

    def test_rejects_unallowlisted_path(self):
        value = valid_arguments()
        value["changes"][0]["path"] = "README.md"
        self.assertFalse(validate_arguments(value))

    def test_rejects_more_changes_than_mission_allowlist(self):
        value = valid_arguments()
        value["changes"] = [
            {"path": path, "content": "x", "reason": "probe"}
            for path in ALLOWED_PATHS
        ] + [{"path": ALLOWED_PATHS[0], "content": "x", "reason": "too many"}]
        self.assertFalse(validate_arguments(value))

    def test_rejects_missing_or_extra_top_level_fields(self):
        value = valid_arguments()
        value.pop("blockers")
        self.assertFalse(validate_arguments(value))
        value = valid_arguments()
        value["unapproved"] = True
        self.assertFalse(validate_arguments(value))

    def test_rejects_invalid_nested_status_or_change_shape(self):
        value = valid_arguments()
        value["acceptance_criteria"][0]["status"] = "done"
        self.assertFalse(validate_arguments(value))
        value = valid_arguments()
        value["changes"][0]["extra"] = "forbidden"
        self.assertFalse(validate_arguments(value))

    def test_analyzer_reports_sanitized_valid_tool_result(self):
        args = json.dumps(valid_arguments())
        payload = {
            "choices": [{
                "finish_reason": "tool_calls",
                "message": {
                    "content": None,
                    "tool_calls": [{
                        "function": {"name": EXPECTED_NAME, "arguments": args}
                    }],
                },
            }],
            "usage": {"prompt_tokens": 7000, "completion_tokens": 1200, "total_tokens": 8200},
        }
        result = analyze_response(payload)
        self.assertTrue(result["native_tool_contract_valid"])
        self.assertEqual(result["case_result"], "native_tool_contract_valid")
        self.assertGreater(result["first_content_chars"], 50)
        self.assertNotIn("content", result)
        self.assertNotIn("arguments", result)
        self.assertNotIn("README.md", repr(result))
        self.assertNotIn(args, repr(result))

    def test_analyzer_flags_truncated_output_even_if_arguments_look_parseable(self):
        payload = {
            "choices": [{
                "finish_reason": "length",
                "message": {
                    "tool_calls": [{
                        "function": {"name": EXPECTED_NAME, "arguments": json.dumps(valid_arguments())}
                    }]
                },
            }]
        }
        result = analyze_response(payload)
        self.assertEqual(result["case_result"], "truncated")
        self.assertFalse(result["native_tool_contract_valid"])

    def test_prompt_override_and_reasoning_effort_preserve_runtime_envelope(self):
        body = build_request_body(
            system_prompt="synthetic system",
            user_prompt="synthetic user",
            reasoning_effort="low",
        )
        self.assertEqual(body["messages"][0]["content"], "synthetic system")
        self.assertEqual(body["messages"][1]["content"], "synthetic user")
        self.assertEqual(body["reasoning_effort"], "low")
        self.assertEqual(body["temperature"], 1.0)
        self.assertEqual(body["top_p"], 0.95)
        self.assertEqual(body["max_tokens"], 12000)
        self.assertEqual(body["tools"][0]["function"]["parameters"], TOOL_SCHEMA)

    def test_analyzer_records_safe_json_error_signature(self):
        malformed = "{ 'summary': 'not strict JSON' }"
        payload = {
            "choices": [{
                "finish_reason": "tool_calls",
                "message": {"tool_calls": [{
                    "function": {"name": EXPECTED_NAME, "arguments": malformed}
                }]},
            }]
        }
        result = analyze_response(payload)
        self.assertEqual(result["tool_arguments_parse_status"], "invalid_json")
        self.assertEqual(result["tool_arguments_prefix_shape"], "python_dict_like_prefix")
        self.assertIsInstance(result["json_error_position"], int)
        self.assertIsInstance(result["json_error_line"], int)
        self.assertIsInstance(result["json_error_column"], int)
        self.assertNotIn(malformed, repr(result))

    def test_analyzer_reports_valid_message_content_fallback_separately(self):
        content = "prefix " + json.dumps(valid_arguments()) + " suffix"
        payload = {
            "choices": [{
                "finish_reason": "stop",
                "message": {"content": content, "tool_calls": []},
            }]
        }
        result = analyze_response(payload)
        self.assertEqual(result["message_content_chars"], len(content))
        self.assertEqual(result["content_fallback_parse_status"], "valid_object")
        self.assertTrue(result["content_fallback_schema_valid"])
        self.assertEqual(result["content_fallback_prefix_shape"], "json_object_prefix")
        self.assertNotIn(content, repr(result))

    def test_analyzer_records_malformed_content_fallback_signature(self):
        content = "{ 'summary': 'not strict JSON' }"
        payload = {
            "choices": [{
                "finish_reason": "stop",
                "message": {"content": content, "tool_calls": []},
            }]
        }
        result = analyze_response(payload)
        self.assertEqual(result["content_fallback_parse_status"], "invalid_json")
        self.assertEqual(result["content_fallback_prefix_shape"], "python_dict_like_prefix")
        self.assertIsInstance(result["content_fallback_error_position"], int)
        self.assertNotIn(content, repr(result))

    def test_analyzer_detects_invalid_json_without_echoing_it(self):
        secretish = "{'not': 'valid json'}"
        payload = {
            "choices": [{
                "finish_reason": "tool_calls",
                "message": {
                    "tool_calls": [{
                        "function": {"name": EXPECTED_NAME, "arguments": secretish}
                    }]
                },
            }]
        }
        result = analyze_response(payload)
        self.assertEqual(result["tool_arguments_parse_status"], "invalid_json")
        self.assertNotIn(secretish, repr(result))


if __name__ == "__main__":
    unittest.main()
