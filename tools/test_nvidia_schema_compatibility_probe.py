import json
import os
import unittest
from unittest.mock import patch

from nvidia_production_tool_contract import (
    ALLOWED_PATHS,
    EXPECTED_NAME,
    TOOL_SCHEMA,
    build_request_body,
)
from nvidia_schema_compatibility_probe import (
    MODEL,
    SCHEMA_NAME,
    analyze_case,
    build_probe_cases,
    run_probe,
    safe_error_class,
    schema_shape_signature,
)


def valid_arguments():
    return {
        "summary": "synthetic protocol probe only",
        "changes": [{
            "path": ALLOWED_PATHS[0],
            "content": "from pathlib import Path\n\ndef main():\n    return 0\n",
            "reason": "A compact inert proposal for protocol testing.",
        }],
        "acceptance_criteria": [{
            "criterion": "Protocol output obeys the exact production schema.",
            "status": "pending",
            "evidence": "Synthetic test payload only; no project work ran.",
        }],
        "goal_complete": False,
        "blockers": [],
        "next_actions": ["Review sanitized channel comparison."],
    }


class RequestParityTests(unittest.TestCase):
    def test_baseline_matches_existing_production_request_builder(self):
        baseline = build_probe_cases()["production_tool_only_low"]
        expected = build_request_body(
            system_prompt=(
                "You are participating in a protocol-only conformance test. "
                "Call the propose_engineering_iteration function exactly once. "
                "Return one JSON object strictly matching the supplied production "
                "schema. Do not write JSON, Markdown, or prose in message.content. "
                "Do not claim tests ran. The function is inert and will never be executed."
            ),
            user_prompt=(
                "Return a synthetic, compact implementation proposal for a read-only "
                "Python mission metadata auditor. Include exactly one change item at "
                "tools/mission_state_audit.py. Use only the supplied allowlist. Include "
                "all six required top-level fields, one acceptance criterion with status "
                "pending and evidence that this is a protocol test, goal_complete=false, "
                "an empty blockers array, and one next_action. Do not execute anything."
            ),
            reasoning_effort="low",
        )
        self.assertEqual(baseline, expected)

    def test_combined_request_differs_only_by_response_format(self):
        cases = build_probe_cases()
        baseline = cases["production_tool_only_low"]
        candidate = cases["production_tool_plus_strict_schema_low"]
        expected = json.loads(json.dumps(baseline))
        expected["response_format"] = {
            "type": "json_schema",
            "json_schema": {
                "name": SCHEMA_NAME,
                "strict": True,
                "schema": TOOL_SCHEMA,
            },
        }
        self.assertEqual(candidate, expected)
        self.assertEqual(candidate["model"], MODEL)
        self.assertEqual(candidate["tools"][0]["function"]["name"], EXPECTED_NAME)
        self.assertEqual(candidate["tools"][0]["function"]["parameters"], TOOL_SCHEMA)
        self.assertEqual(candidate["reasoning_effort"], "low")
        self.assertEqual(candidate["max_tokens"], baseline["max_tokens"])

    def test_tool_and_json_schema_use_exact_same_production_schema(self):
        cases = build_probe_cases()
        self.assertEqual(
            cases["production_tool_plus_strict_schema_low"]["response_format"]["json_schema"]["schema"],
            cases["production_tool_only_low"]["tools"][0]["function"]["parameters"],
        )


class ResponseAnalysisTests(unittest.TestCase):
    def test_native_tool_arguments_are_parsed_without_echoing(self):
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
            "usage": {"prompt_tokens": 100, "completion_tokens": 120, "total_tokens": 220},
        }
        report = analyze_case(payload, 200, "baseline", False)
        self.assertTrue(report["native_tool_contract_valid"])
        self.assertEqual(report["tool_arguments_parse_status"], "valid_object")
        self.assertEqual(report["content_fallback_parse_status"], "missing_payload")
        self.assertFalse(report["response_format_requested"])
        self.assertNotIn(args, repr(report))
        self.assertNotIn(valid_arguments()["changes"][0]["content"], repr(report))

    def test_content_fallback_is_reported_separately(self):
        content = json.dumps(valid_arguments())
        payload = {
            "choices": [{
                "finish_reason": "stop",
                "message": {"content": content, "tool_calls": []},
            }],
        }
        report = analyze_case(payload, 200, "combined", True)
        self.assertFalse(report["native_tool_contract_valid"])
        self.assertEqual(report["tool_arguments_parse_status"], "missing_payload")
        self.assertEqual(report["content_fallback_parse_status"], "valid_object")
        self.assertTrue(report["content_fallback_schema_valid"])
        self.assertTrue(report["response_format_requested"])
        self.assertNotIn(content, repr(report))

    def test_malformed_tool_arguments_report_only_prefix_class_and_position(self):
        malformed = "{'summary': 'python-like'}"
        payload = {
            "choices": [{
                "finish_reason": "tool_calls",
                "message": {"tool_calls": [{
                    "function": {"name": EXPECTED_NAME, "arguments": malformed}
                }]},
            }],
        }
        report = analyze_case(payload, 200, "malformed", False)
        self.assertEqual(report["tool_arguments_parse_status"], "invalid_json")
        self.assertEqual(report["tool_arguments_prefix_shape"], "python_dict_like_prefix")
        self.assertIsInstance(report["json_error_position"], int)
        self.assertNotIn(malformed, repr(report))

    def test_safe_error_class_never_echoes_provider_body(self):
        self.assertEqual(safe_error_class(RuntimeError("http_429")), "http_429")
        self.assertEqual(safe_error_class(RuntimeError("Bearer nvidia-secret")), "RuntimeError")

    def test_run_probe_makes_exactly_two_calls_and_returns_no_raw_payload(self):
        calls = []
        args = json.dumps(valid_arguments())

        def fake_call(api_key, body):
            calls.append(body)
            return ({
                "choices": [{
                    "finish_reason": "tool_calls",
                    "message": {"tool_calls": [{
                        "function": {"name": EXPECTED_NAME, "arguments": args}
                    }]},
                }]
            }, 200)

        reports = run_probe("test-key-never-return", fake_call)
        self.assertEqual(len(calls), 2)
        self.assertEqual(len(reports), 2)
        self.assertTrue(reports[0]["native_tool_contract_valid"])
        self.assertTrue(reports[1]["response_format_requested"])
        self.assertNotIn("test-key-never-return", repr(reports))
        self.assertNotIn(args, repr(reports))
        self.assertTrue(reports[0]["schema_shape"]["change_paths_are_allowlisted"])
        self.assertTrue(reports[1]["schema_shape"]["acceptance_criteria_items_are_valid"])


class LocalExecutionSafetyTests(unittest.TestCase):
    def test_main_without_key_returns_blocked_without_network(self):
        with patch.dict(os.environ, {"NVIDIA_API_KEY": ""}, clear=False):
            with patch("nvidia_schema_compatibility_probe.run_probe") as run:
                from nvidia_schema_compatibility_probe import main
                with patch("builtins.print") as output:
                    self.assertEqual(main(), 2)
        run.assert_not_called()
        self.assertIn("missing_NVIDIA_API_KEY", output.call_args.args[0])
        self.assertNotIn("test-key", output.call_args.args[0])


class SchemaShapeSignatureTests(unittest.TestCase):
    def test_valid_production_object_has_all_shape_flags_true(self):
        args = json.dumps(valid_arguments())
        payload = {
            "choices": [{
                "message": {"tool_calls": [{
                    "function": {"name": EXPECTED_NAME, "arguments": args}
                }]}
            }]
        }
        signature = schema_shape_signature(payload)
        self.assertEqual(signature["tool_argument_object_parse_status"], "valid_object")
        self.assertEqual(signature["required_field_presence_mask"], "111111")
        for key in (
            "summary_is_string",
            "changes_is_list",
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
        ):
            self.assertTrue(signature[key], key)
        self.assertNotIn(args, repr(signature))
        self.assertNotIn(valid_arguments()["changes"][0]["content"], repr(signature))

    def test_missing_changes_is_detected_without_echoing_arguments(self):
        value = valid_arguments()
        value.pop("changes")
        args = json.dumps(value)
        payload = {
            "choices": [{
                "message": {"tool_calls": [{
                    "function": {"name": EXPECTED_NAME, "arguments": args}
                }]}
            }]
        }
        signature = schema_shape_signature(payload)
        self.assertEqual(signature["required_field_presence_mask"], "101111")
        self.assertFalse(signature["changes_is_list"])
        self.assertIsNone(signature["change_count"])
        self.assertNotIn(args, repr(signature))

    def test_nested_change_path_and_field_shape_are_only_boolean_signatures(self):
        value = valid_arguments()
        value["changes"][0]["path"] = "README.md"
        value["changes"][0]["extra"] = "do not reveal"
        args = json.dumps(value)
        payload = {
            "choices": [{
                "message": {"tool_calls": [{
                    "function": {"name": EXPECTED_NAME, "arguments": args}
                }]}
            }]
        }
        signature = schema_shape_signature(payload)
        self.assertFalse(signature["change_items_have_exact_keys"])
        self.assertFalse(signature["change_paths_are_allowlisted"])
        self.assertNotIn("README.md", repr(signature))
        self.assertNotIn("do not reveal", repr(signature))


class MalformedShapeSafetyTests(unittest.TestCase):
    def test_unhashable_status_value_is_classified_not_raised(self):
        value = valid_arguments()
        value["acceptance_criteria"][0]["status"] = ["pending"]
        args = json.dumps(value)
        payload = {
            "choices": [{
                "message": {"tool_calls": [{
                    "function": {"name": EXPECTED_NAME, "arguments": args}
                }]}
            }]
        }
        signature = schema_shape_signature(payload)
        self.assertFalse(signature["acceptance_criteria_items_are_valid"])
        self.assertNotIn(args, repr(signature))


if __name__ == "__main__":
    unittest.main()
