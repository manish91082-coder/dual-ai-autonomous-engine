import unittest
from email.message import Message
from unittest.mock import patch

from nvidia_response_conformance import (
    CASES,
    PROBE_ID,
    analyze_response,
    build_request,
    render_summary,
    send_request,
    _poll_pending,
)


class ProbeRequestTests(unittest.TestCase):
    def test_matrix_has_four_bounded_cases(self):
        self.assertEqual(len(CASES), 4)
        self.assertTrue(all(case.name for case in CASES))

    def test_runtime_like_case_mirrors_high_reasoning_tool_contract(self):
        body = build_request(CASES[0])
        self.assertEqual(body["tool_choice"], "required")
        self.assertFalse(body["parallel_tool_calls"])
        self.assertEqual(body["reasoning_effort"], "high")
        self.assertEqual(body["chat_template_kwargs"], {"enable_thinking": True})
        self.assertNotIn("response_format", body)
        self.assertEqual(body["max_tokens"], 2048)

    def test_low_reasoning_changes_only_reasoning_mode_for_tool_request(self):
        high = build_request(CASES[0])
        low = build_request(CASES[1])
        self.assertEqual(high["tools"], low["tools"])
        self.assertEqual(high["tool_choice"], low["tool_choice"])
        self.assertEqual(high["max_tokens"], low["max_tokens"])
        self.assertEqual(high["chat_template_kwargs"], low["chat_template_kwargs"])
        self.assertNotEqual(high["reasoning_effort"], low["reasoning_effort"])

    def test_schema_only_case_has_no_tools(self):
        body = build_request(CASES[2])
        self.assertNotIn("tools", body)
        self.assertEqual(body["response_format"]["type"], "json_schema")
        self.assertTrue(body["response_format"]["json_schema"]["strict"])

    def test_combined_case_contains_required_tool_and_strict_schema(self):
        body = build_request(CASES[3])
        self.assertIn("tools", body)
        self.assertEqual(body["tool_choice"], "required")
        self.assertEqual(body["response_format"]["type"], "json_schema")
        self.assertEqual(
            body["response_format"]["json_schema"]["schema"],
            body["tools"][0]["function"]["parameters"],
        )



class _FakeHTTPResponse:
    def __init__(self, status, body, headers=None):
        self.status = status
        self._body = body
        self.headers = Message()
        for key, value in (headers or {}).items():
            self.headers[key] = value

    def read(self):
        return self._body

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc_value, traceback):
        return False


class PendingRequestTests(unittest.TestCase):
    def test_202_uses_nvcf_reqid_header_when_body_is_empty(self):
        request_id = "12345678-1234-5678-9abc-1234567890ab"
        response = _FakeHTTPResponse(202, b"{}", {"NVCF-REQID": request_id})
        with patch("nvidia_response_conformance.urllib.request.urlopen", return_value=response), patch(
            "nvidia_response_conformance._poll_pending",
            return_value=({"choices": []}, 200, None),
        ) as poll:
            result = send_request(CASES[1], "test-key-not-used-for-network")

        self.assertEqual(result[1:], (200, None))
        poll.assert_called_once_with(request_id, "test-key-not-used-for-network")

    def test_202_supports_uuid_body_fallback_when_header_is_absent(self):
        request_id = "abcdefab-cdef-4abc-8def-abcdefabcdef"
        response = _FakeHTTPResponse(
            202, ('{"requestId":"' + request_id + '"}').encode("utf-8")
        )
        with patch("nvidia_response_conformance.urllib.request.urlopen", return_value=response), patch(
            "nvidia_response_conformance._poll_pending",
            return_value=({"choices": []}, 200, None),
        ) as poll:
            result = send_request(CASES[1], "test-key-not-used-for-network")

        self.assertEqual(result[1:], (200, None))
        poll.assert_called_once_with(request_id, "test-key-not-used-for-network")

    def test_202_rejects_malformed_request_id_without_polling(self):
        response = _FakeHTTPResponse(202, b"{}", {"NVCF-REQID": "../not-a-uuid"})
        with patch("nvidia_response_conformance.urllib.request.urlopen", return_value=response), patch(
            "nvidia_response_conformance._poll_pending"
        ) as poll:
            result = send_request(CASES[1], "test-key-not-used-for-network")

        self.assertEqual(result, (None, 202, "invalid_pending_request_id"))
        poll.assert_not_called()

    def test_status_poll_rejects_non_uuid_before_network_access(self):
        with patch("nvidia_response_conformance.urllib.request.urlopen") as urlopen:
            result = _poll_pending("../not-a-uuid", "test-key-not-used-for-network")

        self.assertEqual(result, (None, 202, "invalid_pending_request_id"))
        urlopen.assert_not_called()


class ResponseAnalysisTests(unittest.TestCase):
    def test_valid_tool_arguments_are_accepted_without_execution(self):
        payload = {
            "choices": [{
                "finish_reason": "tool_calls",
                "message": {
                    "tool_calls": [{
                        "function": {
                            "name": "probe_response_contract",
                            "arguments": '{"ok":true,"probe_id":"' + PROBE_ID + '"}',
                        }
                    }]
                },
            }],
            "usage": {
                "prompt_tokens": 40,
                "completion_tokens": 50,
                "completion_tokens_details": {"reasoning_tokens": 20},
            },
        }
        result = analyze_response(payload, CASES[1])
        self.assertEqual(result["parse_status"], "valid_object")
        self.assertEqual(result["parser_source"], "tool_arguments")
        self.assertTrue(result["schema_valid"])
        self.assertEqual(result["reasoning_tokens"], 20)
        self.assertEqual(result["case_result"], "native_tool_call_valid")


    def test_tool_request_content_fallback_is_recorded_and_accepted(self):
        payload = {
            "choices": [{
                "finish_reason": "stop",
                "message": {"content": '{"ok":true,"probe_id":"' + PROBE_ID + '"}'},
            }]
        }
        result = analyze_response(payload, CASES[1])
        self.assertFalse(result["expected_tool_seen"])
        self.assertEqual(result["parser_source"], "message_content_fallback")
        self.assertTrue(result["schema_valid"])
        self.assertEqual(result["case_result"], "runtime_content_fallback_only")

    def test_valid_schema_content_is_accepted(self):
        payload = {
            "choices": [{
                "finish_reason": "stop",
                "message": {"content": '{"ok":true,"probe_id":"' + PROBE_ID + '"}'},
            }],
            "usage": {"completion_tokens": 20},
        }
        result = analyze_response(payload, CASES[2])
        self.assertEqual(result["parser_source"], "message_content")
        self.assertTrue(result["schema_valid"])
        self.assertEqual(result["case_result"], "schema_content_valid")

    def test_missing_required_tool_is_incompatible(self):
        payload = {"choices": [{"finish_reason": "stop", "message": {"content": "{}"}}]}
        result = analyze_response(payload, CASES[1])
        self.assertFalse(result["expected_tool_seen"])
        self.assertEqual(result["case_result"], "incompatible_or_inconclusive")

    def test_single_quoted_arguments_are_classified_without_echoing(self):
        payload = {
            "choices": [{
                "finish_reason": "tool_calls",
                "message": {"tool_calls": [{"function": {
                    "name": "probe_response_contract",
                    "arguments": "{'ok': True, 'probe_id': 'x'}",
                }}]},
            }]
        }
        result = analyze_response(payload, CASES[1])
        self.assertEqual(result["parse_status"], "invalid_json")
        self.assertEqual(result["parse_error_class"], "single_quoted_object_candidate")
        self.assertNotIn("arguments", result)
        self.assertNotIn("content", result)

    def test_length_finish_reason_is_not_compatible_even_with_valid_json(self):
        payload = {
            "choices": [{
                "finish_reason": "length",
                "message": {"content": '{"ok":true,"probe_id":"' + PROBE_ID + '"}'},
            }]
        }
        result = analyze_response(payload, CASES[2])
        self.assertTrue(result["schema_valid"])
        self.assertEqual(result["case_result"], "truncated")

    def test_extra_fields_fail_strict_schema_check(self):
        payload = {
            "choices": [{
                "finish_reason": "stop",
                "message": {"content": '{"ok":true,"probe_id":"' + PROBE_ID + '","extra":1}'},
            }]
        }
        result = analyze_response(payload, CASES[2])
        self.assertFalse(result["schema_valid"])

    def test_raw_reasoning_or_model_text_is_never_returned(self):
        payload = {
            "choices": [{
                "finish_reason": "stop",
                "message": {
                    "content": '{"ok":true,"probe_id":"' + PROBE_ID + '"}',
                    "reasoning_content": "PRIVATE-REASONING-MUST-NOT-LEAK",
                },
            }]
        }
        result = analyze_response(payload, CASES[2])
        self.assertNotIn("reasoning_content", result)
        self.assertNotIn("PRIVATE-REASONING-MUST-NOT-LEAK", repr(result))


    def test_schema_only_rejects_unexpected_tool_call(self):
        payload = {
            "choices": [{
                "finish_reason": "tool_calls",
                "message": {
                    "content": '{"ok":true,"probe_id":"' + PROBE_ID + '"}',
                    "tool_calls": [{"function": {
                        "name": "probe_response_contract",
                        "arguments": '{"ok":true,"probe_id":"' + PROBE_ID + '"}',
                    }}],
                },
            }]
        }
        result = analyze_response(payload, CASES[2])
        self.assertTrue(result["content_schema_valid"])
        self.assertEqual(result["tool_call_status"], "unexpected_tool_call")
        self.assertEqual(result["case_result"], "unexpected_tool_call")

    def test_combined_case_reports_tool_and_content_channels_independently(self):
        payload = {
            "choices": [{
                "finish_reason": "tool_calls",
                "message": {
                    "content": '{"ok":true,"probe_id":"' + PROBE_ID + '"}',
                    "tool_calls": [{"function": {
                        "name": "probe_response_contract",
                        "arguments": "{'ok': True}",
                    }}],
                },
            }]
        }
        result = analyze_response(payload, CASES[3])
        self.assertTrue(result["content_schema_valid"])
        self.assertFalse(result["tool_arguments_schema_valid"])
        self.assertEqual(result["parser_source"], "tool_arguments")
        self.assertEqual(result["case_result"], "schema_content_valid_tool_channel_invalid")

    def test_duplicate_expected_tool_calls_are_not_native_contract_success(self):
        valid_args = '{"ok":true,"probe_id":"' + PROBE_ID + '"}'
        payload = {
            "choices": [{
                "finish_reason": "tool_calls",
                "message": {"tool_calls": [
                    {"function": {"name": "probe_response_contract", "arguments": valid_args}},
                    {"function": {"name": "probe_response_contract", "arguments": valid_args}},
                ]},
            }]
        }
        result = analyze_response(payload, CASES[1])
        self.assertEqual(result["tool_call_status"], "duplicate_expected_tool")
        self.assertTrue(result["runtime_parser_valid"])
        self.assertFalse(result["native_tool_contract_valid"])
        self.assertEqual(result["case_result"], "duplicate_tool_call_nonconformant")

    def test_unknown_finish_reason_and_malformed_usage_are_sanitized(self):
        payload = {
            "choices": [{
                "finish_reason": "| injected markdown |",
                "message": {"content": '{"ok":true,"probe_id":"' + PROBE_ID + '"}'},
            }],
            "usage": {
                "prompt_tokens": "not-a-number",
                "completion_tokens": -10,
                "total_tokens": {"unexpected": "object"},
            },
        }
        result = analyze_response(payload, CASES[2])
        self.assertEqual(result["finish_reason"], "other")
        self.assertEqual(result["case_result"], "unexpected_finish_reason")
        self.assertIsNone(result["prompt_tokens"])
        self.assertIsNone(result["completion_tokens"])
        self.assertIsNone(result["total_tokens"])
        summary = render_summary({"results": [result]})
        self.assertNotIn("injected markdown", summary)
        self.assertIn("| other |", summary)

    def test_missing_content_is_reported_as_missing_payload(self):
        result = analyze_response(
            {"choices": [{"finish_reason": "stop", "message": {}}]},
            CASES[2],
        )
        self.assertEqual(result["content_parse_status"], "missing_payload")
        self.assertEqual(result["case_result"], "incompatible_or_inconclusive")


    def test_runtime_content_fallback_extracts_embedded_json_object(self):
        wrapped = 'Diagnostic wrapper: {"ok":true,"probe_id":"' + PROBE_ID + '"} end.'
        payload = {
            "choices": [{
                "finish_reason": "stop",
                "message": {"content": wrapped},
            }]
        }
        result = analyze_response(payload, CASES[1])
        self.assertFalse(result["expected_tool_seen"])
        self.assertEqual(result["parser_source"], "message_content_fallback")
        self.assertEqual(result["content_parse_status"], "invalid_json")
        self.assertEqual(result["content_fallback_parse_status"], "valid_object")
        self.assertTrue(result["content_fallback_schema_valid"])
        self.assertEqual(result["case_result"], "runtime_content_fallback_only")


if __name__ == "__main__":
    unittest.main()
