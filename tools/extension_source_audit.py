#!/usr/bin/env python3
"""Read-only verifier for the immutable Dual AI Studio v2.2.5 source archive.

Exit codes:
  0 - archive integrity PASS
  1 - detected manifest, inventory, path or archive-integrity finding
  2 - invalid CLI input or unreadable repository input

The archive is reconstructed and inspected in memory. This program never
extracts files, writes repository inputs, uses the network or starts processes.
"""
from __future__ import annotations

import argparse
import base64
import binascii
import hashlib
import json
import re
import stat
import sys
import zipfile
from io import BytesIO
from pathlib import Path, PurePosixPath
from typing import Any

EXIT_PASS = 0
EXIT_FINDING = 1
EXIT_INPUT = 2
EXPECTED_PARTS = [f"part-{index:02d}" for index in range(1, 30)]
SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
B64_RE = re.compile(r"^[A-Za-z0-9+/]+={0,2}$")


class AuditFinding(Exception):
    """A deterministic integrity or policy finding."""


class RepositoryInputError(Exception):
    """The repository root or required manifest cannot be read."""


def _json_report(payload: dict[str, Any]) -> str:
    return json.dumps(payload, sort_keys=True, separators=(",", ":"), ensure_ascii=True)


def _validate_relative_path(value: Any, *, require_directory: bool, error_code: str) -> PurePosixPath:
    if not isinstance(value, str) or not value or "\\" in value:
        raise AuditFinding(error_code)
    if value.startswith("/") or re.match(r"^[A-Za-z]:", value):
        raise AuditFinding(error_code)
    if require_directory and not value.endswith("/"):
        raise AuditFinding(error_code)
    if not require_directory and value.endswith("/"):
        raise AuditFinding(error_code)
    candidate = value[:-1] if require_directory else value
    path = PurePosixPath(candidate)
    if not path.parts or path.is_absolute() or any(part in {"", ".", ".."} for part in path.parts):
        raise AuditFinding(error_code)
    if path.as_posix() != candidate:
        raise AuditFinding(error_code)
    return path


def _resolve_repository_path(root: Path, relative: PurePosixPath, *, error_code: str) -> Path:
    current = root
    for part in relative.parts:
        current = current / part
        if current.is_symlink():
            raise AuditFinding(error_code)
    try:
        resolved = current.resolve(strict=True)
    except OSError:
        raise AuditFinding(error_code) from None
    try:
        resolved.relative_to(root)
    except ValueError:
        raise AuditFinding(error_code) from None
    return resolved


def _read_manifest(root: Path) -> dict[str, Any]:
    manifest_path = root / "extension" / "package-manifest.json"
    if (root / "extension").is_symlink() or manifest_path.is_symlink():
        raise RepositoryInputError("manifest_unreadable")
    try:
        manifest_path.resolve(strict=True).relative_to(root)
        raw = manifest_path.read_text(encoding="utf-8")
    except (OSError, ValueError, UnicodeError):
        raise RepositoryInputError("manifest_unreadable") from None
    try:
        value = json.loads(raw)
    except json.JSONDecodeError:
        raise AuditFinding("manifest_json_invalid") from None
    if not isinstance(value, dict):
        raise AuditFinding("manifest_schema_invalid")
    required = {
        "source_name", "version", "archive_path", "archive_sha256",
        "archive_entries", "regular_files", "expanded_bytes",
        "source_root", "archive_parts",
    }
    if not required.issubset(value):
        raise AuditFinding("manifest_schema_invalid")
    if not isinstance(value["source_name"], str) or not value["source_name"].endswith(".zip"):
        raise AuditFinding("manifest_schema_invalid")
    if not isinstance(value["version"], str) or not value["version"]:
        raise AuditFinding("manifest_schema_invalid")
    if not isinstance(value["archive_sha256"], str) or not SHA256_RE.fullmatch(value["archive_sha256"]):
        raise AuditFinding("manifest_schema_invalid")
    for key in ("archive_entries", "regular_files", "expanded_bytes"):
        if type(value[key]) is not int or value[key] < 0:
            raise AuditFinding("manifest_schema_invalid")
    if value["archive_entries"] < value["regular_files"]:
        raise AuditFinding("manifest_schema_invalid")
    if value["archive_parts"] != EXPECTED_PARTS:
        raise AuditFinding("archive_parts_order_or_schema_mismatch")
    _validate_relative_path(
        value["archive_path"], require_directory=True, error_code="archive_path_unsafe"
    )
    _validate_relative_path(
        value["source_root"], require_directory=True, error_code="source_root_unsafe"
    )
    return value


def _read_archive_bytes(root: Path, manifest: dict[str, Any]) -> bytes:
    relative = _validate_relative_path(
        manifest["archive_path"], require_directory=True, error_code="archive_path_unsafe"
    )
    directory = _resolve_repository_path(
        root, relative, error_code="archive_directory_unsafe"
    )
    if not directory.is_dir():
        raise AuditFinding("archive_directory_missing")

    try:
        entries = list(directory.iterdir())
    except OSError:
        raise RepositoryInputError("archive_directory_unreadable") from None
    names = sorted(entry.name for entry in entries)
    if names != sorted(EXPECTED_PARTS):
        raise AuditFinding("archive_shard_inventory_mismatch")
    for entry in entries:
        if entry.is_symlink() or not entry.is_file():
            raise AuditFinding("archive_shard_not_regular_file")

    encoded_parts: list[str] = []
    for name in EXPECTED_PARTS:
        path = directory / name
        try:
            part = path.read_text(encoding="ascii").strip()
        except (OSError, UnicodeError):
            raise RepositoryInputError("archive_shard_unreadable") from None
        if not part:
            raise AuditFinding("archive_shard_empty")
        encoded_parts.append(part)

    encoded = "".join(encoded_parts)
    if not B64_RE.fullmatch(encoded):
        raise AuditFinding("archive_base64_invalid")
    try:
        archive_bytes = base64.b64decode(encoded, validate=True)
    except (binascii.Error, ValueError):
        raise AuditFinding("archive_base64_invalid") from None
    if base64.b64encode(archive_bytes).decode("ascii") != encoded:
        raise AuditFinding("archive_base64_noncanonical")
    digest = hashlib.sha256(archive_bytes).hexdigest()
    if digest != manifest["archive_sha256"]:
        raise AuditFinding("archive_sha256_mismatch")
    return archive_bytes


def _validate_zip_member(name: str, source_root: str) -> bool:
    """Validate one canonical ZIP member name; return True for a directory."""
    if not isinstance(name, str) or not name or "\\" in name or name.startswith("/"):
        raise AuditFinding("zip_member_path_unsafe")
    is_directory = name.endswith("/")
    candidate = name[:-1] if is_directory else name
    if not candidate or re.match(r"^[A-Za-z]:", candidate):
        raise AuditFinding("zip_member_path_unsafe")
    path = PurePosixPath(candidate)
    if path.is_absolute() or any(part in {"", ".", ".."} for part in path.parts):
        raise AuditFinding("zip_member_path_unsafe")
    if path.as_posix() != candidate:
        raise AuditFinding("zip_member_path_unsafe")
    canonical_name = path.as_posix() + ("/" if is_directory else "")
    if canonical_name != name or not name.startswith(source_root):
        raise AuditFinding("zip_member_path_unsafe")
    return is_directory


def _validate_zip(archive_bytes: bytes, manifest: dict[str, Any]) -> dict[str, Any]:
    try:
        archive = zipfile.ZipFile(BytesIO(archive_bytes), mode="r")
    except Exception:
        raise AuditFinding("archive_zip_invalid") from None

    with archive:
        infos = archive.infolist()
        names = [info.filename for info in infos]
        if len(names) != len(set(names)):
            raise AuditFinding("zip_duplicate_member")
        if len(infos) != manifest["archive_entries"]:
            raise AuditFinding("archive_entry_count_mismatch")
        regular_files = 0
        expanded_bytes = 0
        source_root = manifest["source_root"]

        for info in infos:
            is_directory = _validate_zip_member(info.filename, source_root)
            if info.flag_bits & 0x1:
                raise AuditFinding("zip_encrypted_member")
            file_type = stat.S_IFMT(info.external_attr >> 16)
            if file_type not in (0, stat.S_IFREG, stat.S_IFDIR):
                raise AuditFinding("zip_special_member_type")
            if is_directory and file_type == stat.S_IFREG:
                raise AuditFinding("zip_member_type_mismatch")
            if not is_directory and file_type == stat.S_IFDIR:
                raise AuditFinding("zip_member_type_mismatch")
            if not is_directory:
                regular_files += 1
                expanded_bytes += info.file_size

        if regular_files != manifest["regular_files"]:
            raise AuditFinding("archive_regular_file_count_mismatch")
        if expanded_bytes != manifest["expanded_bytes"]:
            raise AuditFinding("archive_expanded_bytes_mismatch")
        try:
            corrupt_member = archive.testzip()
        except Exception:
            # zipfile can surface codec-specific errors (for example zlib.error
            # or lzma.LZMAError) for corrupt or unsupported compressed members.
            raise AuditFinding("zip_crc_check_failed") from None
        if corrupt_member is not None:
            raise AuditFinding("zip_crc_check_failed")

    return {
        "archive_entries": len(infos),
        "regular_files": regular_files,
        "expanded_bytes": expanded_bytes,
    }


def audit_repository(root_path: Path) -> dict[str, Any]:
    try:
        root = root_path.expanduser().resolve(strict=True)
    except OSError:
        raise RepositoryInputError("repository_root_unreadable") from None
    if not root.is_dir():
        raise RepositoryInputError("repository_root_not_directory")
    manifest = _read_manifest(root)
    archive_bytes = _read_archive_bytes(root, manifest)
    counts = _validate_zip(archive_bytes, manifest)
    return {
        "status": "PASS",
        "version": manifest["version"],
        "archive_sha256": manifest["archive_sha256"],
        "archive_parts": len(manifest["archive_parts"]),
        **counts,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Read-only verifier for the immutable Dual AI Studio v2.2.5 source archive."
    )
    parser.add_argument(
        "--root",
        type=Path,
        default=Path(__file__).resolve().parents[1],
        help="repository root (default: detected from this script location)",
    )
    parser.add_argument(
        "--json",
        action="store_true",
        help="print deterministic machine-readable JSON",
    )
    args = parser.parse_args(argv)

    try:
        report = audit_repository(args.root)
    except AuditFinding as exc:
        report = {"status": "FAIL", "error": str(exc)}
        exit_code = EXIT_FINDING
    except RepositoryInputError as exc:
        report = {"status": "ERROR", "error": str(exc)}
        exit_code = EXIT_INPUT
    except Exception:
        report = {"status": "ERROR", "error": "unexpected_repository_input_error"}
        exit_code = EXIT_INPUT
    else:
        exit_code = EXIT_PASS

    if args.json:
        print(_json_report(report))
    elif exit_code == EXIT_PASS:
        print(
            "PASS: immutable Chrome extension source archive verified "
            f"(version={report['version']}, parts={report['archive_parts']}, "
            f"entries={report['archive_entries']}, files={report['regular_files']}, "
            f"expanded_bytes={report['expanded_bytes']}, "
            f"sha256={report['archive_sha256']})."
        )
    else:
        print(f"{report['status']}: {report['error']}")
    return exit_code


if __name__ == "__main__":
    raise SystemExit(main())
