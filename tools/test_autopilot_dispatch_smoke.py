import unittest
from unittest.mock import patch

from autopilot_dispatch_smoke import (
    SmokeError,
    dispatch_and_wait,
)


REPOSITORY = "manish91082-coder/dual-ai-autonomous-engine"
WORKFLOW = "autopilot-dispatch-smoke.yml"
BRANCH = "main"
SENDER_ID = "47825000000"
TOKEN = "test-token-not-for-logs"


def receiver_run(**overrides):
    run = {
        "id": 47825000001,
        "run_number": 70,
        "display_title": f"AUTOPILOT_DISPATCH_RECEIVER_{SENDER_ID}",
        "event": "workflow_dispatch",
        "head_branch": BRANCH,
        "path": f".github/workflows/{WORKFLOW}@refs/heads/main",
        "status": "completed",
        "conclusion": "success",
    }
    run.update(overrides)
    return run


class DispatchSmokeTests(unittest.TestCase):
    def test_dispatches_once_and_accepts_only_correlated_successful_receiver(self):
        calls = []

        def requester(method, url, token, payload=None):
            calls.append((method, url, token, payload))
            if method == "POST":
                return {}
            return {"workflow_runs": [receiver_run()]}

        result = dispatch_and_wait(
            repository=REPOSITORY,
            workflow_file=WORKFLOW,
            branch=BRANCH,
            sender_run_id=SENDER_ID,
            token=TOKEN,
            requester=requester,
            monotonic=lambda: 0.0,
            sleeper=lambda _seconds: None,
        )

        self.assertEqual(result.run_id, 47825000001)
        self.assertEqual(result.conclusion, "success")
        self.assertEqual(sum(call[0] == "POST" for call in calls), 1)
        post = next(call for call in calls if call[0] == "POST")
        self.assertIn("/actions/workflows/autopilot-dispatch-smoke.yml/dispatches", post[1])
        self.assertEqual(
            post[3],
            {"ref": BRANCH, "inputs": {"mode": "receiver", "correlation_id": SENDER_ID}},
        )
        self.assertTrue(all(call[2] == TOKEN for call in calls))

    def test_ignores_unrelated_or_wrong_branch_receiver_runs(self):
        def requester(_method, _url, _token, _payload=None):
            return {
                "workflow_runs": [
                    receiver_run(display_title="unrelated"),
                    receiver_run(head_branch="feature/other"),
                ]
            }

        with patch("autopilot_dispatch_smoke.time.monotonic", side_effect=[0.0, 2.0]):
            with self.assertRaisesRegex(TimeoutError, "receiver_run_timeout"):
                dispatch_and_wait(
                    repository=REPOSITORY,
                    workflow_file=WORKFLOW,
                    branch=BRANCH,
                    sender_run_id=SENDER_ID,
                    token=TOKEN,
                    timeout_seconds=1,
                    poll_interval_seconds=0,
                    requester=requester,
                    sleeper=lambda _seconds: None,
                )

    def test_polls_until_the_correlated_receiver_completes(self):
        calls = []
        responses = [
            {"workflow_runs": [receiver_run(status="queued", conclusion=None)]},
            {"workflow_runs": [receiver_run(status="completed", conclusion="success")]},
        ]

        def requester(method, _url, _token, _payload=None):
            if method == "POST":
                return {}
            calls.append(method)
            return responses.pop(0)

        result = dispatch_and_wait(
            repository=REPOSITORY,
            workflow_file=WORKFLOW,
            branch=BRANCH,
            sender_run_id=SENDER_ID,
            token=TOKEN,
            requester=requester,
            monotonic=lambda: 0.0,
            sleeper=lambda _seconds: None,
        )

        self.assertEqual(result.run_id, 47825000001)
        self.assertEqual(calls, ["GET", "GET"])

    def test_rejects_receiver_failure(self):
        def requester(method, _url, _token, _payload=None):
            if method == "POST":
                return {}
            return {"workflow_runs": [receiver_run(conclusion="failure")]}

        with self.assertRaisesRegex(SmokeError, "receiver_run_failed"):
            dispatch_and_wait(
                repository=REPOSITORY,
                workflow_file=WORKFLOW,
                branch=BRANCH,
                sender_run_id=SENDER_ID,
                token=TOKEN,
                requester=requester,
                monotonic=lambda: 0.0,
                sleeper=lambda _seconds: None,
            )

    def test_rejects_wrong_workflow_path(self):
        def requester(method, _url, _token, _payload=None):
            if method == "POST":
                return {}
            return {"workflow_runs": [receiver_run(path=".github/workflows/other.yml@main")]}

        with patch("autopilot_dispatch_smoke.time.monotonic", side_effect=[0.0, 2.0]):
            with self.assertRaisesRegex(TimeoutError, "receiver_run_timeout"):
                dispatch_and_wait(
                    repository=REPOSITORY,
                    workflow_file=WORKFLOW,
                    branch=BRANCH,
                    sender_run_id=SENDER_ID,
                    token=TOKEN,
                    timeout_seconds=1,
                    poll_interval_seconds=0,
                    requester=requester,
                    sleeper=lambda _seconds: None,
                )

    def test_rejects_invalid_sender_id_before_network(self):
        called = []

        def requester(*_args, **_kwargs):
            called.append(True)
            return {}

        with self.assertRaisesRegex(ValueError, "invalid_sender_run_id"):
            dispatch_and_wait(
                repository=REPOSITORY,
                workflow_file=WORKFLOW,
                branch=BRANCH,
                sender_run_id="not-a-run",
                token=TOKEN,
                requester=requester,
            )
        self.assertEqual(called, [])

    def test_rejects_multiple_correlated_receiver_runs(self):
        def requester(method, _url, _token, _payload=None):
            if method == "POST":
                return {}
            return {"workflow_runs": [receiver_run(), receiver_run(id=47825000002)]}

        with self.assertRaisesRegex(SmokeError, "duplicate_correlated_receiver_runs"):
            dispatch_and_wait(
                repository=REPOSITORY,
                workflow_file=WORKFLOW,
                branch=BRANCH,
                sender_run_id=SENDER_ID,
                token=TOKEN,
                requester=requester,
                monotonic=lambda: 0.0,
                sleeper=lambda _seconds: None,
            )


if __name__ == "__main__":
    unittest.main()
