import unittest

from nvidia_issue5_context_probe import SYSTEM_PROMPT, USER_PROMPT, build_probe_body
from nvidia_production_tool_contract import ALLOWED_PATHS, EXPECTED_NAME


class Issue5ContextProbeTests(unittest.TestCase):
    def test_prompt_carries_issue5_goal_and_all_allowlisted_paths(self):
        for path in ALLOWED_PATHS:
            self.assertIn(path, USER_PROMPT)
        self.assertIn("DRAFT_PR_CREATED_AUTOMATICALLY", USER_PROMPT)
        self.assertIn("last_review", USER_PROMPT)
        self.assertIn("seven acceptance criteria", USER_PROMPT)

    def test_high_and_low_differ_only_by_reasoning_effort(self):
        high = build_probe_body("high")
        low = build_probe_body("low")
        high_compare = dict(high)
        low_compare = dict(low)
        high_compare["reasoning_effort"] = "same"
        low_compare["reasoning_effort"] = "same"
        self.assertEqual(high_compare, low_compare)
        self.assertEqual(high["reasoning_effort"], "high")
        self.assertEqual(low["reasoning_effort"], "low")

    def test_exact_tool_schema_and_runtime_flags_are_preserved(self):
        body = build_probe_body("high")
        self.assertEqual(body["tools"][0]["function"]["name"], EXPECTED_NAME)
        self.assertEqual(body["tool_choice"], "required")
        self.assertFalse(body["parallel_tool_calls"])
        self.assertEqual(body["max_tokens"], 12000)
        self.assertEqual(body["chat_template_kwargs"], {
            "enable_thinking": True,
            "force_nonempty_content": True,
        })
        self.assertNotIn("response_format", body)

    def test_prompt_requests_one_inert_large_source_change(self):
        self.assertIn("exactly ONE change item", USER_PROMPT)
        self.assertIn("2500–4000 characters", USER_PROMPT)
        self.assertIn("not submitted to Issue #5", USER_PROMPT)
        self.assertIn("never execute", SYSTEM_PROMPT)


if __name__ == "__main__":
    unittest.main()
