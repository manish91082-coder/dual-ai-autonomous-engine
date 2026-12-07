import tempfile
import unittest
from pathlib import Path

from apply_primary_reasoning_overlay import apply_overlay, PRIMARY_HIGH, PRIMARY_LOW, REVIEW_HIGH


class PrimaryReasoningOverlayTests(unittest.TestCase):
    def _fixture(self):
        return (
            "def model_request_options(model):\n"
            + PRIMARY_HIGH + "\n"
            + REVIEW_HIGH + "\n"
        )

    def test_changes_only_primary_build_to_low(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "orchestrator.py"
            original = self._fixture()
            path.write_text(original, encoding="utf-8")
            apply_overlay(path)
            updated = path.read_text(encoding="utf-8")
            self.assertIn(PRIMARY_LOW, updated)
            self.assertIn(REVIEW_HIGH, updated)
            self.assertNotIn(PRIMARY_HIGH, updated)

    def test_fails_closed_if_primary_anchor_is_missing(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "orchestrator.py"
            path.write_text(REVIEW_HIGH, encoding="utf-8")
            with self.assertRaisesRegex(RuntimeError, "primary reasoning anchor"):
                apply_overlay(path)

    def test_fails_closed_if_anchor_is_ambiguous(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "orchestrator.py"
            path.write_text(PRIMARY_HIGH + "\n" + PRIMARY_HIGH + "\n" + REVIEW_HIGH, encoding="utf-8")
            with self.assertRaisesRegex(RuntimeError, "primary reasoning anchor"):
                apply_overlay(path)

    def test_fails_closed_if_review_is_not_high(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "orchestrator.py"
            path.write_text(PRIMARY_HIGH + "\n", encoding="utf-8")
            with self.assertRaisesRegex(RuntimeError, "independent-review reasoning anchor"):
                apply_overlay(path)


if __name__ == "__main__":
    unittest.main()
