import unittest

from autopilot_dispatch_smoke import (
    SmokeError,
    dispatch_and_wait,
)


REPOSITORY = "manish91082-coder/dual-ai-autonomous-engine"
WORKFLOW = "autopilot-dispatch-smoke.yml"
BRANCH = "main"
SENDER_ID = "47825000000"
RECEIVER_ID = 47825000001
TOKEN = "test-token-not-for-logs"


def receiver_run(**overrides):
    run = {
        "id": RECEIVER_ID,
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


def dispatch_response(**overrides):
    response = {"workflow_run_id": RECEIVER_ID}
    response.update(overrides)
    return response


class DispatchSmokeTests(unittest.TestCase):
    def test_dispatches_once_and_verifies_the_exact_run_id_returned_by_github(self):
        calls = []

        def requester(method, url, token, payload=None):
            calls.append((method, url, token, payload))
            if method == "POST":
                return dispatch_response()
            return receiver_run()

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

        self.assertEqual(result.run_id, RECEIVER_ID)
        self.assertEqual(result.conclusion, "success")
        self.assertEqual(sum(call[0] == "POST" for call in calls), 1)
        self.assertEqual(
            next(call[1] for call in calls if call[0] == "GET"),
            f"https://api.github.com/repos/{REPOSITORY}/actions/runs/{RECEIVER_ID}",
        )
        post = next(call for call in calls if call[0] == "POST")
        self.assertIn("/actions/workflows/autopilot-dispatch-smoke.yml/dispatches", post[1])
        self.assertEqual(
            post[3],
            {"ref": BRANCH, "inputs": {"mode": "receiver", "correlation_id": SENDER_ID}},
        )
        self.assertTrue(all(call[2] == TOKEN for call in calls))

    def test_polls_until_the_exact_receiver_run_completes(self):
        calls = []
        responses = [
            receiver_run(status="queued", conclusion=None),
            receiver_run(status="in_progress", conclusion=None),
            receiver_run(status="completed", conclusion="success"),
        ]

        def requester(method, _url, _token, _payload=None):
            if method == "POST":
                return dispatch_response()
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
        self.assertEqual(result.run_id, RECEIVER_ID)
        self.assertEqual(calls, ["GET", "GET", "GET"])

    def test_retries_only_a_temporary_not_found_after_accepted_dispatch(self):
        calls = []

        def requester(method, _url, _token, _payload=None):
            if method == "POST":
                return dispatch_response()
            calls.append(method)
            if len(calls) == 1:
                raise SmokeError("github_api_http_404")
            return receiver_run()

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
        self.assertEqual(result.run_id, RECEIVER_ID)
        self.assertEqual(calls, ["GET", "GET"])

    def test_rejects_receiver_identity_mismatch(self):
        for mutation in (
            {"display_title": "unrelated"},
            {"event": "push"},
            {"head_branch": "feature/other"},
            {"path": ".github/workflows/other.yml@refs/heads/main"},
            {"id": RECEIVER_ID + 1},
        ):
            with self.subTest(mutation=mutation):
                def requester(method, _url, _token, _payload=None):
                    if method == "POST":
                        return dispatch_response()
                    return receiver_run(**mutation)

                with self.assertRaisesRegex(SmokeError, "dispatched_receiver_identity_mismatch"):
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

    def test_rejects_receiver_failure(self):
        def requester(method, _url, _token, _payload=None):
            if method == "POST":
                return dispatch_response()
            return receiver_run(conclusion="failure")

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

    def test_times_out_when_receiver_never_appears(self):
        calls = []

        def requester(method, _url, _token, _payload=None):
            if method == "POST":
                return dispatch_response()
            calls.append(method)
            raise SmokeError("github_api_http_404")

        ticks = iter([0.0, 2.0])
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
                monotonic=lambda: next(ticks),
                sleeper=lambda _seconds: None,
            )
        self.assertEqual(calls, ["GET"])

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

    def test_rejects_missing_workflow_run_id_in_dispatch_response(self):
        calls = []

        def requester(*_args, **_kwargs):
            calls.append(True)
            return {}

        with self.assertRaisesRegex(ValueError, "dispatch_response_missing_workflow_run_id"):
            dispatch_and_wait(
                repository=REPOSITORY,
                workflow_file=WORKFLOW,
                branch=BRANCH,
                sender_run_id=SENDER_ID,
                token=TOKEN,
                requester=requester,
            )
        self.assertEqual(len(calls), 1)

    def test_rejects_invalid_dispatch_run_id_before_polling(self):
        calls = []

        def requester(*_args, **_kwargs):
            calls.append(True)
            return dispatch_response(workflow_run_id=True)

        with self.assertRaisesRegex(ValueError, "dispatch_response_missing_workflow_run_id"):
            dispatch_and_wait(
                repository=REPOSITORY,
                workflow_file=WORKFLOW,
                branch=BRANCH,
                sender_run_id=SENDER_ID,
                token=TOKEN,
                requester=requester,
            )
        self.assertEqual(len(calls), 1)


if __name__ == "__main__":
    unittest.main()
