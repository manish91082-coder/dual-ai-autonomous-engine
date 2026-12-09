import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from auto_agent_autocontinue import dispatch_lock_marker, load_policy, parse_goal_contract, should_continue


OWNER = "manish91082-coder"
CONFIG = {
    "schema_version": 1,
    "enabled": True,
    "owner_login": OWNER,
    "max_iterations_ceiling": 8,
    "max_model_calls": 18,
    "continue_after_statuses": ["PATCH_REJECTED_OR_FAILED"],
    "required_last_test_status": "NOT_RUN",
    "continue_after_reason_prefixes": ["JSONDecodeError:"],
    "max_one_dispatch_per_completed_run": True,
    "auto_send": False,
    "auto_merge": False,
    "auto_deploy": False,
}


def issue(body=None):
    return {
        "number": 5,
        "title": "[AUTO-ENG] Example bounded mission",
        "state": "open",
        "user": {"login": OWNER},
        "body": body or '<!-- AUTO-AGENT:BEGIN -->\n{"goal":"test","max_iterations":6}\n<!-- AUTO-AGENT:END -->',
    }


def state(iteration=5, calls=5, status="PATCH_REJECTED_OR_FAILED"):
    return {
        "issue_number": 5,
        "iteration": iteration,
        "model_calls": calls,
        "status": status,
        "last_test_status": "NOT_RUN",
        "_blob_sha": "new-sha",
        "history": [{"iteration": iteration, "phase": "implementation_attempt_rejected", "reason": "JSONDecodeError: malformed native arguments"}],
    }


class AutocontinuePolicyTests(unittest.TestCase):
    def test_policy_can_be_loaded_from_staged_runner_temp_path(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "autopilot-policy.json"
            path.write_text(json.dumps(CONFIG), encoding="utf-8")
            with patch.dict(os.environ, {"AUTOPILOT_POLICY_PATH": str(path)}):
                self.assertEqual(load_policy()["owner_login"], OWNER)

    def test_dispatches_one_next_iteration_after_new_persisted_rejection(self):
        before = {"iteration": 4, "model_calls": 4, "sha": "old-sha"}
        self.assertEqual(should_continue(CONFIG, issue(), state(), before, OWNER),
                         (True, "bounded_continuation_approved", 6))

    def test_stops_if_policy_allows_automatic_send_merge_or_deploy(self):
        before = {"iteration": 4, "model_calls": 4, "sha": "old-sha"}
        for flag in ("auto_send", "auto_merge", "auto_deploy"):
            config = dict(CONFIG)
            config[flag] = True
            self.assertFalse(should_continue(config, issue(), state(), before, OWNER)[0])

    def test_stops_if_dispatch_lock_policy_is_disabled(self):
        config = dict(CONFIG, max_one_dispatch_per_completed_run=False)
        self.assertFalse(should_continue(
            config, issue(), state(),
            {"iteration": 4, "model_calls": 4, "sha": "old-sha"}, OWNER
        )[0])

    def test_parses_issue_machine_contract_wrapped_in_json_fence(self):
        body = (
            "intro\n<!-- AUTO-AGENT:BEGIN -->\n```json\n"
            + json.dumps({"goal": "safe", "max_iterations": 6})
            + "\n```\n<!-- AUTO-AGENT:END -->\n"
        )
        self.assertEqual(parse_goal_contract(body)["max_iterations"], 6)
    def test_stops_when_disabled(self):
        config = dict(CONFIG, enabled=False)
        ok, reason, next_iteration = should_continue(config, issue(), state(), {"iteration": 4, "model_calls": 4, "sha": "old-sha"}, OWNER)
        self.assertFalse(ok)
        self.assertEqual(reason, "autopilot_disabled")
        self.assertIsNone(next_iteration)

    def test_stops_for_non_owner_actor_or_non_owner_issue(self):
        before = {"iteration": 4, "model_calls": 4, "sha": "old-sha"}
        self.assertFalse(should_continue(CONFIG, issue(), state(), before, "random-user")[0])
        other = issue()
        other["user"] = {"login": "random-user"}
        self.assertFalse(should_continue(CONFIG, other, state(), before, OWNER)[0])

    def test_stops_for_non_auto_eng_closed_or_mismatched_issue(self):
        before = {"iteration": 4, "model_calls": 4, "sha": "old-sha"}
        other = issue()
        other["title"] = "Ordinary issue"
        self.assertFalse(should_continue(CONFIG, other, state(), before, OWNER)[0])
        closed = issue()
        closed["state"] = "closed"
        self.assertFalse(should_continue(CONFIG, closed, state(), before, OWNER)[0])
        self.assertFalse(should_continue(CONFIG, issue(), dict(state(), issue_number=9), before, OWNER)[0])

    def test_stops_when_state_not_new_or_status_not_retryable(self):
        before = {"iteration": 5, "model_calls": 5, "sha": "new-sha"}
        self.assertFalse(should_continue(CONFIG, issue(), state(), before, OWNER)[0])
        before = {"iteration": 4, "model_calls": 4, "sha": "old-sha"}
        self.assertFalse(should_continue(CONFIG, issue(), state(status="VERIFYING"), before, OWNER)[0])

    def test_stops_at_issue_iteration_or_model_call_budget(self):
        before = {"iteration": 5, "model_calls": 5, "sha": "old-sha"}
        self.assertFalse(should_continue(CONFIG, issue(), state(iteration=6), before, OWNER)[0])
        self.assertFalse(should_continue(CONFIG, issue(), state(calls=18), before, OWNER)[0])

    def test_stops_if_rejection_is_not_json_serialization_failure(self):
        bad = state()
        bad["history"][-1]["reason"] = "HTTP 429 provider rate limit"
        self.assertFalse(should_continue(
            CONFIG, issue(), bad,
            {"iteration": 4, "model_calls": 4, "sha": "old-sha"}, OWNER
        )[0])

    def test_stops_if_iteration_was_not_incremented_by_exactly_one(self):
        self.assertFalse(should_continue(
            CONFIG, issue(), state(iteration=6),
            {"iteration": 4, "model_calls": 4, "sha": "old-sha"}, OWNER
        )[0])

    def test_allows_first_iteration_rejection_from_an_empty_pre_mission_baseline(self):
        before = {"iteration": -1, "model_calls": 0, "sha": ""}
        first = state(iteration=1, calls=1)
        first["_blob_sha"] = "first-persisted-state-sha"

        self.assertEqual(
            should_continue(CONFIG, issue(), first, before, OWNER),
            (True, "bounded_continuation_approved", 2),
        )

    def test_empty_baseline_does_not_allow_skipping_past_iteration_one(self):
        before = {"iteration": -1, "model_calls": 0, "sha": ""}
        skipped = state(iteration=2, calls=2)
        skipped["_blob_sha"] = "persisted-state-sha"

        self.assertEqual(
            should_continue(CONFIG, issue(), skipped, before, OWNER),
            (False, "iteration_counter_not_single_step", None),
        )

    def test_empty_baseline_still_requires_a_new_persisted_state_blob(self):
        before = {"iteration": -1, "model_calls": 0, "sha": ""}
        first = state(iteration=1, calls=1)
        first["_blob_sha"] = ""

        self.assertEqual(
            should_continue(CONFIG, issue(), first, before, OWNER),
            (False, "no_new_persisted_attempt", None),
        )

    def test_stops_if_latest_attempt_not_a_rejected_implementation(self):
        bad = state()
        bad["history"] = [{"iteration": 5, "phase": "implementation_attempt_started"}]
        self.assertFalse(should_continue(CONFIG, issue(), bad, {"iteration": 4, "model_calls": 4, "sha": "old-sha"}, OWNER)[0])

    def test_dispatch_lock_marker_is_unique_and_validated(self):
        self.assertEqual(dispatch_lock_marker("47810000000"),
                         "<!-- DUAL-AI-AUTOPILOT-DISPATCH:47810000000 -->")
        with self.assertRaisesRegex(ValueError, "invalid_workflow_run_id"):
            dispatch_lock_marker("not-a-run-id")

    def test_allows_only_configured_codex_app_bot_with_exact_issue_review_resume_marker(self):
        before = {"iteration": 4, "model_calls": 4, "sha": "old-sha"}
        marker = (
            "<!-- AUTO-AGENT-RESUME -->\\n"
            "<!-- DUAL-AI-CODEX-REVIEW:5:17:" + "a" * 40 + ":1 -->"
        )
        env = {
            "DUAL_AI_STUDIO_APP_BOT_LOGIN": "dual-ai-studio[bot]",
            "GITHUB_EVENT_NAME": "issue_comment",
            "GITHUB_COMMENT_LOGIN": "dual-ai-studio[bot]",
            "GITHUB_COMMENT_TYPE": "Bot",
            "GITHUB_COMMENT_BODY": marker,
        }
        with patch.dict(os.environ, env, clear=False):
            self.assertEqual(
                should_continue(CONFIG, issue(), state(), before, "dual-ai-studio[bot]"),
                (True, "bounded_continuation_approved", 6),
            )

    def test_rejects_codex_app_bot_resume_with_wrong_issue_or_event_identity(self):
        before = {"iteration": 4, "model_calls": 4, "sha": "old-sha"}
        marker = (
            "<!-- AUTO-AGENT-RESUME -->\\n"
            "<!-- DUAL-AI-CODEX-REVIEW:5:17:" + "b" * 40 + ":1 -->"
        )
        base = {
            "DUAL_AI_STUDIO_APP_BOT_LOGIN": "dual-ai-studio[bot]",
            "GITHUB_EVENT_NAME": "issue_comment",
            "GITHUB_COMMENT_LOGIN": "dual-ai-studio[bot]",
            "GITHUB_COMMENT_TYPE": "Bot",
            "GITHUB_COMMENT_BODY": marker,
        }
        invalid_contexts = [
            dict(base, GITHUB_COMMENT_LOGIN="different[bot]"),
            dict(base, GITHUB_COMMENT_TYPE="User"),
            dict(base, GITHUB_EVENT_NAME="issues"),
            dict(base, GITHUB_COMMENT_BODY=marker.replace("REVIEW:5:", "REVIEW:99:")),
            dict(base, GITHUB_COMMENT_BODY="<!-- AUTO-AGENT-RESUME -->"),
            dict(base, DUAL_AI_STUDIO_APP_BOT_LOGIN=""),
        ]
        for env in invalid_contexts:
            with self.subTest(env=env), patch.dict(os.environ, env, clear=False):
                self.assertFalse(
                    should_continue(CONFIG, issue(), state(), before, "dual-ai-studio[bot]")[0]
                )

    def test_stops_if_goal_contract_is_missing_or_unparseable(self):
        bad_issue = issue("no machine contract")
        self.assertFalse(should_continue(CONFIG, bad_issue, state(), {"iteration": 4, "model_calls": 4, "sha": "old-sha"}, OWNER)[0])


if __name__ == "__main__":
    unittest.main()
