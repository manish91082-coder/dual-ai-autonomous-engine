import base64
import contextlib
import hashlib
import io
import json
import struct
import sys
import tempfile
import unittest
import warnings
import zipfile
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))

from extension_source_audit import audit_repository, main


SOURCE_ROOT = "Dual-AI-Studio-test/"
PARTS = [f"part-{index:02d}" for index in range(1, 30)]


def _zip_bytes(entries=None):
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", compression=zipfile.ZIP_STORED) as archive:
        archive.writestr(SOURCE_ROOT, b"")
        if entries is None:
            entries = [
                (SOURCE_ROOT + "manifest.json", b'{"manifest_version":3}'),
                (SOURCE_ROOT + "README.md", b"fixture-source"),
            ]
        for name, content in entries:
            archive.writestr(name, content)
    return buffer.getvalue()


def _split_parts(encoded):
    return [
        encoded[(index * len(encoded)) // 29:((index + 1) * len(encoded)) // 29]
        for index in range(29)
    ]


def _make_repo(root, zip_bytes=None, manifest_overrides=None):
    root.mkdir(parents=True, exist_ok=True)
    archive_dir = root / "extension" / "source-v2.2.5-public.zip.b64"
    archive_dir.mkdir(parents=True, exist_ok=True)
    payload = zip_bytes if zip_bytes is not None else _zip_bytes()
    encoded = base64.b64encode(payload).decode("ascii")
    for name, chunk in zip(PARTS, _split_parts(encoded)):
        (archive_dir / name).write_text(chunk, encoding="ascii")
    manifest = {
        "source_name": "Dual-AI-Studio-test.zip",
        "version": "2.2.5",
        "archive_path": "extension/source-v2.2.5-public.zip.b64/",
        "archive_sha256": hashlib.sha256(payload).hexdigest(),
        "archive_entries": 3,
        "regular_files": 2,
        "expanded_bytes": len(b'{"manifest_version":3}') + len(b"fixture-source"),
        "source_root": SOURCE_ROOT,
        "archive_parts": PARTS[:],
        "provenance": "synthetic test fixture",
        "live_chrome_verified": False,
    }
    if manifest_overrides:
        manifest.update(manifest_overrides)
    (root / "extension" / "package-manifest.json").write_text(
        json.dumps(manifest, sort_keys=True), encoding="utf-8"
    )
    return root


def _snapshot(root):
    result = {}
    for path in sorted(p for p in root.rglob("*") if p.is_file()):
        result[str(path.relative_to(root))] = hashlib.sha256(path.read_bytes()).hexdigest()
    return result


def _run_cli(root, json_mode=True):
    output = io.StringIO()
    argv = ["extension_source_audit.py", "--root", str(root)]
    if json_mode:
        argv.append("--json")
    with patch.object(sys, "argv", argv), contextlib.redirect_stdout(output):
        code = main()
    return code, output.getvalue()


class ExtensionSourceAuditTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name) / "repo"
        _make_repo(self.root)

    def tearDown(self):
        self.temp.cleanup()

    def test_valid_archive_passes_and_reports_manifest_counts(self):
        report = audit_repository(self.root)
        self.assertEqual(report["status"], "PASS")
        self.assertEqual(report["archive_parts"], 29)
        self.assertEqual(report["archive_entries"], 3)
        self.assertEqual(report["regular_files"], 2)
        self.assertEqual(report["version"], "2.2.5")

    def test_missing_shard_is_a_deterministic_integrity_finding(self):
        (self.root / "extension/source-v2.2.5-public.zip.b64/part-13").unlink()
        with self.assertRaisesRegex(Exception, "archive_shard_inventory_mismatch"):
            audit_repository(self.root)

    def test_reordered_manifest_parts_are_rejected(self):
        path = self.root / "extension/package-manifest.json"
        manifest = json.loads(path.read_text("utf-8"))
        manifest["archive_parts"][0], manifest["archive_parts"][1] = (
            manifest["archive_parts"][1], manifest["archive_parts"][0]
        )
        path.write_text(json.dumps(manifest), encoding="utf-8")
        with self.assertRaisesRegex(Exception, "archive_parts_order_or_schema_mismatch"):
            audit_repository(self.root)

    def test_swapped_shard_contents_are_rejected_by_archive_hash(self):
        archive_dir = self.root / "extension/source-v2.2.5-public.zip.b64"
        first = archive_dir / "part-01"
        second = archive_dir / "part-02"
        first_bytes, second_bytes = first.read_bytes(), second.read_bytes()
        first.write_bytes(second_bytes)
        second.write_bytes(first_bytes)
        with self.assertRaisesRegex(Exception, "archive_sha256_mismatch"):
            audit_repository(self.root)

    def test_symlinked_archive_directory_is_rejected(self):
        archive_dir = self.root / "extension/source-v2.2.5-public.zip.b64"
        external = Path(self.temp.name) / "external"
        external.mkdir()
        for path in archive_dir.iterdir():
            (external / path.name).write_bytes(path.read_bytes())
        for path in archive_dir.iterdir():
            path.unlink()
        archive_dir.rmdir()
        archive_dir.symlink_to(external, target_is_directory=True)
        with self.assertRaisesRegex(Exception, "archive_directory_unsafe"):
            audit_repository(self.root)

    def test_symlinked_archive_shard_is_rejected(self):
        archive_dir = self.root / "extension/source-v2.2.5-public.zip.b64"
        shard = archive_dir / "part-01"
        external = Path(self.temp.name) / "external-part"
        external.write_bytes(shard.read_bytes())
        shard.unlink()
        shard.symlink_to(external)
        with self.assertRaisesRegex(Exception, "archive_shard_not_regular_file"):
            audit_repository(self.root)

    def test_invalid_base64_is_rejected(self):
        part = self.root / "extension/source-v2.2.5-public.zip.b64/part-01"
        part.write_text("!!!!", encoding="ascii")
        with self.assertRaisesRegex(Exception, "archive_base64_invalid"):
            audit_repository(self.root)

    def test_malformed_manifest_json_is_an_integrity_finding(self):
        path = self.root / "extension/package-manifest.json"
        path.write_text("{not-json", encoding="utf-8")
        with self.assertRaisesRegex(Exception, "manifest_json_invalid"):
            audit_repository(self.root)

    def test_corrupt_deflated_stream_is_rejected(self):
        buffer = io.BytesIO()
        with zipfile.ZipFile(buffer, "w", compression=zipfile.ZIP_DEFLATED) as archive:
            archive.writestr(SOURCE_ROOT, b"")
            archive.writestr(SOURCE_ROOT + "manifest.json", b"A" * 4096)
            archive.writestr(SOURCE_ROOT + "README.md", b"B" * 4096)
        payload = buffer.getvalue()
        with zipfile.ZipFile(io.BytesIO(payload), "r") as archive:
            info = archive.getinfo(SOURCE_ROOT + "manifest.json")
        changed = bytearray(payload)
        name_length, extra_length = struct.unpack_from("<HH", changed, info.header_offset + 26)
        data_start = info.header_offset + 30 + name_length + extra_length
        changed[data_start] ^= 0xFF
        _make_repo(self.root, bytes(changed), {
            "archive_entries": 3,
            "expanded_bytes": 8192,
        })
        with self.assertRaisesRegex(Exception, "zip_crc_check_failed"):
            audit_repository(self.root)

    def test_archive_sha256_mismatch_is_rejected(self):
        path = self.root / "extension/package-manifest.json"
        manifest = json.loads(path.read_text("utf-8"))
        manifest["archive_sha256"] = "0" * 64
        path.write_text(json.dumps(manifest), encoding="utf-8")
        with self.assertRaisesRegex(Exception, "archive_sha256_mismatch"):
            audit_repository(self.root)

    def test_corrupt_zip_crc_is_rejected_even_when_archive_hash_matches(self):
        payload = _zip_bytes()
        with zipfile.ZipFile(io.BytesIO(payload), "r") as archive:
            info = archive.getinfo(SOURCE_ROOT + "manifest.json")
        changed = bytearray(payload)
        name_length, extra_length = struct.unpack_from("<HH", changed, info.header_offset + 26)
        data_start = info.header_offset + 30 + name_length + extra_length
        changed[data_start] ^= 0x01
        _make_repo(self.root, bytes(changed))
        with self.assertRaisesRegex(Exception, "zip_crc_check_failed"):
            audit_repository(self.root)

    def test_duplicate_zip_member_is_rejected(self):
        buffer = io.BytesIO()
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", UserWarning)
            with zipfile.ZipFile(buffer, "w", compression=zipfile.ZIP_STORED) as archive:
                archive.writestr(SOURCE_ROOT, b"")
                archive.writestr(SOURCE_ROOT + "manifest.json", b"first")
                archive.writestr(SOURCE_ROOT + "manifest.json", b"second")
                archive.writestr(SOURCE_ROOT + "README.md", b"fixture")
        _make_repo(self.root, buffer.getvalue())
        with self.assertRaisesRegex(Exception, "zip_duplicate_member"):
            audit_repository(self.root)

    def test_unsafe_zip_member_path_is_rejected(self):
        payload = _zip_bytes([
            (SOURCE_ROOT + "manifest.json", b"{}"),
            (SOURCE_ROOT + "../escape.txt", b"no"),
        ])
        _make_repo(self.root, payload, {
            "archive_entries": 3,
            "expanded_bytes": 4,
        })
        with self.assertRaisesRegex(Exception, "zip_member_path_unsafe"):
            audit_repository(self.root)

    def test_manifest_metadata_mismatch_is_rejected(self):
        path = self.root / "extension/package-manifest.json"
        manifest = json.loads(path.read_text("utf-8"))
        manifest["expanded_bytes"] += 1
        path.write_text(json.dumps(manifest), encoding="utf-8")
        with self.assertRaisesRegex(Exception, "archive_expanded_bytes_mismatch"):
            audit_repository(self.root)

    def test_manifest_archive_path_traversal_is_rejected(self):
        path = self.root / "extension/package-manifest.json"
        manifest = json.loads(path.read_text("utf-8"))
        manifest["archive_path"] = "../outside/"
        path.write_text(json.dumps(manifest), encoding="utf-8")
        with self.assertRaisesRegex(Exception, "archive_path_unsafe"):
            audit_repository(self.root)

    def test_json_output_is_byte_for_byte_deterministic(self):
        first = _run_cli(self.root, json_mode=True)
        second = _run_cli(self.root, json_mode=True)
        self.assertEqual(first, second)
        code, output = first
        self.assertEqual(code, 0)
        parsed = json.loads(output)
        self.assertEqual(parsed["status"], "PASS")

    def test_cli_returns_exit_code_one_for_integrity_findings(self):
        part = self.root / "extension/source-v2.2.5-public.zip.b64/part-01"
        part.write_text("!!!!", encoding="ascii")
        code, output = _run_cli(self.root, json_mode=True)
        self.assertEqual(code, 1)
        self.assertEqual(json.loads(output), {
            "error": "archive_base64_invalid",
            "status": "FAIL",
        })

    def test_cli_returns_exit_code_two_for_unreadable_repository_root(self):
        missing_root = Path(self.temp.name) / "missing-repository"
        output = io.StringIO()
        with patch.object(
            sys, "argv", ["extension_source_audit.py", "--root", str(missing_root), "--json"]
        ), contextlib.redirect_stdout(output):
            code = main()
        self.assertEqual(code, 2)
        self.assertEqual(json.loads(output.getvalue()), {
            "error": "repository_root_unreadable",
            "status": "ERROR",
        })

    def test_human_output_is_byte_for_byte_deterministic(self):
        first = _run_cli(self.root, json_mode=False)
        second = _run_cli(self.root, json_mode=False)
        self.assertEqual(first, second)
        self.assertEqual(first[0], 0)
        self.assertIn("PASS: immutable Chrome extension source archive verified", first[1])

    def test_source_inputs_are_unchanged_by_audit(self):
        before = _snapshot(self.root)
        audit_repository(self.root)
        after = _snapshot(self.root)
        self.assertEqual(before, after)


if __name__ == "__main__":
    unittest.main()
