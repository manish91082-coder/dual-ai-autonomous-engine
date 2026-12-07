#!/usr/bin/env python3
"""Apply the evidence-based primary-model reasoning profile to an extracted runtime copy.

The checksum-pinned archive remains unchanged. This narrowly scoped overlay is
applied only to the build runner's temporary copy; the independent Ultra review
continues to use the original high-reasoning profile.
"""
from __future__ import annotations

import argparse
from pathlib import Path

PRIMARY_HIGH = (
    '    elif model == MODEL_PRIMARY:\n'
    '        options["reasoning_effort"] = "high"'
)
PRIMARY_LOW = (
    '    elif model == MODEL_PRIMARY:\n'
    '        # Evidence: high exhausted the 12k completion cap on the full task-shaped probe.\n'
    '        options["reasoning_effort"] = "low"'
)
REVIEW_HIGH = (
    '    elif model == MODEL_REVIEW:\n'
    '        options["reasoning_effort"] = "high"'
)


def apply_overlay(path: Path) -> None:
    source = path.read_text(encoding="utf-8")
    if source.count(PRIMARY_HIGH) != 1:
        raise RuntimeError("Pinned runtime primary reasoning anchor is absent or ambiguous.")
    if source.count(REVIEW_HIGH) != 1:
        raise RuntimeError("Pinned runtime independent-review reasoning anchor is absent or ambiguous.")
    updated = source.replace(PRIMARY_HIGH, PRIMARY_LOW, 1)
    if updated.count('elif model == MODEL_PRIMARY:\n        options["reasoning_effort"] = "low"') != 0:
        raise RuntimeError("Unexpected primary reasoning overlay shape.")
    review = updated.split(REVIEW_HIGH, 1)
    if len(review) != 2:
        raise RuntimeError("Independent review high-reasoning setting was not preserved.")
    path.write_text(updated, encoding="utf-8")


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("runtime_orchestrator", type=Path)
    args = parser.parse_args()
    if not args.runtime_orchestrator.is_file():
        raise SystemExit("Extracted pinned orchestrator file is missing.")
    apply_overlay(args.runtime_orchestrator)
    print("Primary implementation reasoning profile: low; independent review: high.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
