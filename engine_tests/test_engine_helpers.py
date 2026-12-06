import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from engine.orchestrator import (
    apply_changes,
    changes_tool,
    enforce_allowed_paths,
    is_protected_path,
    is_system_state_path,
    parse_goal,
    select_allowlisted_changes,
    stable_goal_hash,
    tool_result,
    review_meets_completion_gate,
    load_state,
    model_calls_needed_before_build,
    has_symlink_component,
    _criterion_text,
    model_request_options,
    poll_nvidia_request,
)


class PathPolicyTests(unittest.TestCase):
    def test_rejects_workflow_and_engine_paths(self):
        self.assertTrue(is_protected_path(".github/workflows/auto-agent.yml"))
        self.assertTrue(is_protected_path("engine/orchestrator.py"))
        self.assertTrue(is_protected_path(".auto-agent/policy.json"))

    def test_rejects_traversal_and_secrets(self):
        self.assertTrue(is_protected_path("../outside.py"))
        self.assertTrue(is_protected_path("config/.env"))
        self.assertTrue(is_protected_path("keys/private.pem"))

    def test_allows_normal_source_files(self):
        self.assertFalse(is_protected_path("src/app.py"))
        self.assertFalse(is_protected_path("docs/architecture.md"))

    def test_only_system_state_can_be_committed_under_agent_dir(self):
        self.assertTrue(is_system_state_path(".auto-agent/runs/123/state.json"))
        self.assertFalse(is_system_state_path(".auto-agent/policy.json"))
        self.assertFalse(is_system_state_path(".auto-agent/runs/123/arbitrary.py"))

    def test_protected_prefix_matching_is_case_insensitive(self):
        self.assertTrue(is_protected_path(".GITHUB/workflows/pipeline.yml"))
        self.assertTrue(is_protected_path("ENGINE/orchestrator.py"))

    def test_rejects_symlinked_parent_components(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "repo"
            root.mkdir()
            target = root / "protected"
            target.mkdir()
            (root / "alias").symlink_to(target, target_is_directory=True)
            with patch("engine.orchestrator.REPO_ROOT", root):
                self.assertTrue(has_symlink_component("alias/inside.py"))
                self.assertFalse(has_symlink_component("normal/inside.py"))

    def test_mission_allowlist_excludes_internal_state_but_rejects_other_project_files(self):
        ok, project, unexpected = enforce_allowed_paths(
            ["docs/FIRST-AUTONOMOUS-MISSION.md", ".auto-agent/runs/1/state.json"],
            ["docs/FIRST-AUTONOMOUS-MISSION.md"],
        )
        self.assertTrue(ok)
        self.assertEqual(project, ["docs/FIRST-AUTONOMOUS-MISSION.md"])
        self.assertEqual(unexpected, [])

        ok, project, unexpected = enforce_allowed_paths(
            ["docs/FIRST-AUTONOMOUS-MISSION.md", "README.md", ".auto-agent/runs/1/state.json"],
            ["docs/FIRST-AUTONOMOUS-MISSION.md"],
        )
        self.assertFalse(ok)
        self.assertIn("README.md", unexpected)

    def test_dynamic_change_tool_limits_items_and_path_enum(self):
        schema = changes_tool(["docs/one.md"])[0]["function"]["parameters"]["properties"]["changes"]
        self.assertEqual(schema["maxItems"], 1)
        self.assertEqual(schema["items"]["properties"]["path"]["enum"], ["docs/one.md"])

    def test_apply_changes_rejects_path_outside_mission_allowlist(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            with patch("engine.orchestrator.REPO_ROOT", root):
                with self.assertRaisesRegex(RuntimeError, "outside this mission's allowlist"):
                    apply_changes([{"path": "README.md", "content": "unsafe scope", "reason": "test"}], ["docs/one.md"])
                touched = apply_changes([{"path": "docs/one.md", "content": "safe scope", "reason": "test"}], ["docs/one.md"])
                self.assertEqual(touched, ["docs/one.md"])
                self.assertEqual((root / "docs/one.md").read_text("utf-8"), "safe scope")

    def test_parse_goal_rejects_protected_allowlist_path(self):
        payload = {"goal": "Test", "allowed_paths": [".github/workflows/auto-agent.yml"]}
        issue = {"body": "<!-- AUTO-AGENT:BEGIN -->" + json.dumps(payload) + "<!-- AUTO-AGENT:END -->"}
        with self.assertRaisesRegex(RuntimeError, "Protected or unsafe allowed path"):
            parse_goal(issue)


class NvidiaRequestTests(unittest.TestCase):
    def test_request_options_are_model_specific_and_do_not_use_sdk_extra_body(self):
        lightning = model_request_options("nvidia/nemotron-3.5-lightning-30b-a3b")
        self.assertEqual(lightning["reasoning_budget"], 8192)
        self.assertNotIn("reasoning_effort", lightning)
        self.assertNotIn("extra_body", lightning)
        self.assertTrue(lightning["chat_template_kwargs"]["force_nonempty_content"])

        super_vl = model_request_options("nvidia/nemotron-3.5-super-vl-120b-a12b")
        self.assertEqual(super_vl["reasoning_effort"], "high")
        self.assertNotIn("extra_body", super_vl)

        ultra = model_request_options("nvidia/nemotron-3-ultra-550b-a55b")
        self.assertEqual(ultra["reasoning_effort"], "high")
        self.assertEqual(ultra["reasoning_budget"], 16384)

    def test_pending_request_poll_accepts_completed_response(self):
        class Response:
            status = 200
            def __enter__(self): return self
            def __exit__(self, *_): return False
            def read(self): return b'{"choices": [{"message": {"content": "done"}}]}'
        with patch("engine.orchestrator.urllib.request.urlopen", return_value=Response()) as opener, \
             patch("engine.orchestrator.time.sleep"):
            result = poll_nvidia_request("request-123", "test-key")
        self.assertEqual(result["choices"][0]["message"]["content"], "done")
        self.assertIn("/v1/status/request-123", opener.call_args.args[0].full_url)

    def test_pending_request_identifier_is_validated(self):
        with self.assertRaisesRegex(RuntimeError, "invalid pending"):
            poll_nvidia_request("../secrets", "test-key")


class GoalContractTests(unittest.TestCase):
    def test_parse_goal_contract(self):
        payload = {
            "goal": "Build a tested API",
            "project_id": "thread-1",
            "workspace_title": "Test",
            "context": [{"role": "user", "text": "Earlier context"}],
            "max_iterations": 6,
            "allowed_paths": ["src/app.py"],
        }
        issue = {"body": "Intro\n<!-- AUTO-AGENT:BEGIN -->\n" + json.dumps(payload) + "\n<!-- AUTO-AGENT:END -->"}
        parsed = parse_goal(issue)
        self.assertEqual(parsed["goal"], "Build a tested API")
        self.assertEqual(parsed["max_iterations"], 6)
        self.assertEqual(len(parsed["context"]), 1)
        self.assertEqual(parsed["allowed_paths"], ["src/app.py"])

    def test_rejects_missing_context_block(self):
        with self.assertRaises(RuntimeError):
            parse_goal({"body": "plain issue body"})

    def test_rejects_empty_goal(self):
        payload = {"goal": "  "}
        issue = {"body": "<!-- AUTO-AGENT:BEGIN -->" + json.dumps(payload) + "<!-- AUTO-AGENT:END -->"}
        with self.assertRaises(RuntimeError):
            parse_goal(issue)

    def test_canonical_criteria_normalize_whitespace_and_case_only(self):
        self.assertEqual(_criterion_text("  Build   passes  "), "build passes")
        self.assertNotEqual(_criterion_text("Build passes"), _criterion_text("Build deploys"))

    def test_hash_is_stable(self):
        self.assertEqual(stable_goal_hash("goal"), stable_goal_hash("goal"))
        self.assertNotEqual(stable_goal_hash("goal"), stable_goal_hash("different"))

    def test_tool_result_parses_function_arguments(self):
        response = {"choices": [{"message": {"tool_calls": [{"function": {
            "name": "expected_tool", "arguments": json.dumps({"decision": "continue"})
        }}]}}]}
        self.assertEqual(tool_result(response, "expected_tool"), {"decision": "continue"})


class PersistentStateTests(unittest.TestCase):
    def test_creates_initial_state_when_missing(self):
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp) / "123" / "state.json"
            with patch("engine.orchestrator.state_path", return_value=target):
                state = load_state(123, {"goal": "Build a tested API"})
            self.assertEqual(state["issue_number"], 123)
            self.assertEqual(state["goal_hash"], stable_goal_hash("Build a tested API"))
            self.assertEqual(state["status"], "PLANNING")

    def test_refuses_goal_change_in_existing_mission_state(self):
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp) / "123" / "state.json"
            target.parent.mkdir(parents=True)
            target.write_text(json.dumps({"goal_hash": stable_goal_hash("Original goal")}), encoding="utf-8")
            with patch("engine.orchestrator.state_path", return_value=target):
                with self.assertRaisesRegex(RuntimeError, "goal differs"):
                    load_state(123, {"goal": "Changed goal"})

    def test_refuses_corrupt_existing_state(self):
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp) / "123" / "state.json"
            target.parent.mkdir(parents=True)
            target.write_text("{not-json", encoding="utf-8")
            with patch("engine.orchestrator.state_path", return_value=target):
                with self.assertRaisesRegex(RuntimeError, "unreadable"):
                    load_state(123, {"goal": "Original goal"})

    def test_budget_reserves_implementation_and_review(self):
        self.assertEqual(model_calls_needed_before_build({"acceptance_criteria": []}), 3)
        self.assertEqual(model_calls_needed_before_build({"acceptance_criteria": [{"criterion": "A"}]}), 2)


class CompletionGateTests(unittest.TestCase):
    def test_accepts_only_fully_evidenced_review(self):
        review = {
            "acceptance_criteria": [
                {"criterion": "A", "status": "verified", "evidence": "unit test passed"},
                {"criterion": "B", "status": "verified", "evidence": "build passed"},
            ],
            "critical_findings": [],
            "evidence_gaps": [],
        }
        self.assertTrue(review_meets_completion_gate(review, ["A", "B"]))
        self.assertFalse(review_meets_completion_gate(review, ["A", "C"]))

    def test_rejects_duplicate_or_renamed_criteria(self):
        review = {
            "acceptance_criteria": [
                {"criterion": "A", "status": "verified", "evidence": "test 1"},
                {"criterion": "A", "status": "verified", "evidence": "test 2"},
            ],
            "critical_findings": [],
            "evidence_gaps": [],
        }
        self.assertFalse(review_meets_completion_gate(review, ["A", "B"]))
        review["acceptance_criteria"] = [
            {"criterion": "Different wording", "status": "verified", "evidence": "test"}
        ]
        self.assertFalse(review_meets_completion_gate(review, ["A"]))

    def test_rejects_missing_or_unverified_evidence(self):
        review = {
            "acceptance_criteria": [{"criterion": "A", "status": "verified", "evidence": "test passed"}],
            "critical_findings": [],
            "evidence_gaps": [],
        }
        self.assertFalse(review_meets_completion_gate(review, ["A", "B"]))
        review["acceptance_criteria"][0]["evidence"] = ""
        self.assertFalse(review_meets_completion_gate(review, ["A"]))

    def test_rejects_critical_findings_and_empty_contract(self):
        review = {
            "acceptance_criteria": [{"criterion": "A", "status": "verified", "evidence": "test passed"}],
            "critical_findings": ["unsafe secret handling"],
            "evidence_gaps": [],
        }
        self.assertFalse(review_meets_completion_gate(review, ["A"]))
        self.assertFalse(review_meets_completion_gate(review, []))



class AllowlistFilterTests(unittest.TestCase):
    def test_select_allowlist_discards_unapproved_paths(self):
        proposed = [
            {"path": "README.md", "content": "not allowed", "reason": "extra"},
            {"path": "docs/one.md", "content": "approved", "reason": "requested"},
            {"path": "src/other.py", "content": "not allowed", "reason": "extra"},
        ]
        selected, discarded = select_allowlisted_changes(proposed, ["docs/one.md"])
        self.assertEqual([item["path"] for item in selected], ["docs/one.md"])
        self.assertEqual(discarded, 2)

    def test_select_allowlist_keeps_last_duplicate_for_same_allowed_path(self):
        proposed = [
            {"path": "docs/one.md", "content": "first", "reason": "old"},
            {"path": "docs/one.md", "content": "last", "reason": "latest"},
        ]
        selected, discarded = select_allowlisted_changes(proposed, ["docs/one.md"])
        self.assertEqual(len(selected), 1)
        self.assertEqual(selected[0]["content"], "last")
        self.assertEqual(discarded, 1)

    def test_select_allowlist_returns_empty_when_no_approved_path_proposed(self):
        selected, discarded = select_allowlisted_changes(
            [{"path": "README.md", "content": "not allowed", "reason": "extra"}],
            ["docs/one.md"],
        )
        self.assertEqual(selected, [])
        self.assertEqual(discarded, 1)


if __name__ == "__main__":
    unittest.main()
