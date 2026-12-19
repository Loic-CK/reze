"""Shared installer logging, validation, download, and archive operations."""

from __future__ import annotations

import hashlib
import os
import shutil
import stat
import struct
import sys
import tarfile
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from typing import Callable, Sequence


def _read_installer_version() -> str:
    """Return root VERSION text when present, else 'unknown'."""
    version_path = os.path.join(
        os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))),
        "VERSION",
    )
    try:
        with open(version_path, "r", encoding="utf-8") as fh:
            ver = fh.read().strip()
        return ver or "unknown"
    except OSError:
        return "unknown"


DEFAULT_USER_AGENT = f"reze-installer/{_read_installer_version()}"


def log(msg: str) -> None:
    """Write a flushed installer status message to standard output."""
    print(f"[install] {msg}", flush=True)


def warn(msg: str) -> None:
    """Write a flushed installer warning to standard error."""
    print(f"[install] WARN: {msg}", file=sys.stderr, flush=True)


def sha256_file(path: str) -> str:
    """Return the lowercase SHA-256 hex digest of a file read in chunks."""
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        while True:
            chunk = fh.read(65536)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def strip_dot_slash(path: str) -> str:
    """Normalize separators and remove repeated leading ``./`` components."""
    norm = path.replace("\\", "/")
    while norm.startswith("./"):
        norm = norm[2:]
    return norm


def ensure_safe_child(root_dir: str, rel_path: str) -> str:
    """Resolve rel_path inside root_dir, rejecting path traversal."""
    root_real = os.path.realpath(root_dir)
    clean_rel = strip_dot_slash(rel_path).lstrip("/")
    if not clean_rel:
        raise ValueError(f"Empty archive member path: {rel_path!r}")
    parts = clean_rel.split("/")
    if ".." in parts:
        raise ValueError(f"Unsafe archive member path: {rel_path!r}")
    dest_real = os.path.realpath(os.path.join(root_real, clean_rel))
    if dest_real != root_real and os.path.commonpath([root_real, dest_real]) != root_real:
        raise ValueError(f"Unsafe archive member path: {rel_path!r}")
    return dest_real


def validate_goldsrc_mdl(path: str) -> bool:
    """Return whether ``path`` has the expected GoldSrc StudioMDL v10 header."""
    if not os.path.isfile(path) or os.path.getsize(path) < 244:
        return False
    with open(path, "rb") as fh:
        hdr = fh.read(8)
    if len(hdr) < 8 or hdr[:4] != b"IDST":
        return False
    ver = struct.unpack_from("<I", hdr, 4)[0]
    return ver == 10


def patch_mdl_header_name(path: str, internal_name: str) -> None:
    """Write null-padded 64-byte internal studiohdr_t.name at offset 8..72."""
    raw_name = internal_name.encode("ascii", errors="ignore")[:63]
    padded = raw_name.ljust(64, b"\x00")
    with open(path, "r+b") as fh:
        fh.seek(8)
        fh.write(padded)


def validate_goldsrc_bsp(path: str) -> bool:
    """Return whether ``path`` has the minimum size and GoldSrc BSP v30 header."""
    if not os.path.isfile(path) or os.path.getsize(path) < 1024:
        return False
    with open(path, "rb") as fh:
        hdr = fh.read(4)
    if len(hdr) < 4:
        return False
    return struct.unpack_from("<I", hdr, 0)[0] == 30


def normalize_urls(
    url: str | Sequence[str],
    fallback_urls: Sequence[str] | None = None,
) -> list[str]:
    """Return ordered, deduplicated non-empty download URLs."""
    if isinstance(url, (bytes, bytearray)):
        raise TypeError("url must be a str or sequence of str, not bytes")
    raw: list[str] = [url] if isinstance(url, str) else list(url)
    if fallback_urls:
        raw.extend(fallback_urls)
    deduped: list[str] = []
    for candidate in raw:
        cleaned = candidate.strip()
        if cleaned and cleaned not in deduped:
            deduped.append(cleaned)
    if not deduped:
        raise ValueError("At least one download URL is required")
    return deduped


_LOOPBACK_HOSTS = frozenset({"127.0.0.1", "localhost", "::1"})


def _is_loopback_http_url(url: str) -> bool:
    """Return True only for plain HTTP URLs pointing at a loopback host."""
    try:
        parsed = urllib.parse.urlsplit(url)
    except ValueError:
        return False
    return (
        parsed.scheme.lower() == "http"
        and (parsed.hostname or "").lower() in _LOOPBACK_HOSTS
    )


def _validate_download_url(url: str, *, allow_loopback_http: bool = False) -> None:
    """Allow HTTPS URLs (and loopback HTTP only when the initial URL is loopback HTTP)."""
    parsed = urllib.parse.urlsplit(url)
    scheme = parsed.scheme.lower()
    host = (parsed.hostname or "").lower()
    if scheme == "https" and host:
        return
    if allow_loopback_http and scheme == "http" and host in _LOOPBACK_HOSTS:
        return
    raise ValueError(f"Disallowed download URL scheme (HTTPS required): {url}")


class _HttpsOnlyRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Reject redirects that downgrade from HTTPS or target disallowed schemes."""

    def __init__(self, *, allow_loopback_http: bool = False) -> None:
        super().__init__()
        self._allow_loopback_http = allow_loopback_http

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        _validate_download_url(newurl, allow_loopback_http=self._allow_loopback_http)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def _download_single_url(
    url: str,
    dest_path: str,
    expected_sha256: str,
    retries: int,
    timeout: int,
    user_agent: str,
    checksum: Callable[[str], str],
) -> bool:
    """Download and verify a single URL, returning ``False`` only on HTTP 404."""
    allow_loopback_http = _is_loopback_http_url(url)
    _validate_download_url(url, allow_loopback_http=allow_loopback_http)
    opener = urllib.request.build_opener(
        _HttpsOnlyRedirectHandler(allow_loopback_http=allow_loopback_http)
    )
    last_err: Exception | None = None
    for attempt in range(1, retries + 1):
        tmp_fd, tmp_path = tempfile.mkstemp(
            dir=os.path.dirname(os.path.abspath(dest_path)),
            prefix=".dl-",
            suffix=".tmp",
        )
        os.close(tmp_fd)
        try:
            req = urllib.request.Request(url, headers={"User-Agent": user_agent})
            with opener.open(req, timeout=timeout) as resp, open(tmp_path, "wb") as out:
                shutil.copyfileobj(resp, out, 65536)
            if os.path.getsize(tmp_path) == 0:
                raise RuntimeError(f"Downloaded empty file from {url}")
            if expected_sha256:
                got = checksum(tmp_path)
                if got != expected_sha256:
                    raise RuntimeError(
                        f"SHA-256 mismatch for {url}: expected {expected_sha256}, got {got}"
                    )
            os.replace(tmp_path, dest_path)
            return True
        except ValueError:
            if os.path.exists(tmp_path):
                os.remove(tmp_path)
            raise
        except urllib.error.HTTPError as exc:
            if os.path.exists(tmp_path):
                os.remove(tmp_path)
            if exc.code == 404:
                return False
            last_err = exc
        except Exception as exc:  # noqa: BLE001
            if os.path.exists(tmp_path):
                os.remove(tmp_path)
            last_err = exc
        if attempt < retries:
            time.sleep(attempt)
    raise RuntimeError(f"Failed downloading {url}: {last_err}")


def download_file(
    url: str | Sequence[str],
    dest_path: str,
    expected_sha256: str = "",
    retries: int = 3,
    timeout: int = 45,
    user_agent: str = DEFAULT_USER_AGENT,
    sha256_fn: Callable[[str], str] | None = None,
    fallback_urls: Sequence[str] | None = None,
) -> bool:
    """Download and optionally verify a file, returning ``False`` only on HTTP 404.

    Accepts a single URL or an ordered sequence of URLs (plus optional
    ``fallback_urls``). Multi-URL fallback requires ``expected_sha256`` so
    every mirror candidate is strictly verified. A valid existing file is
    reused; checksum mismatches are never accepted.
    """
    urls = normalize_urls(url, fallback_urls)
    if len(urls) > 1 and not expected_sha256:
        raise ValueError("expected_sha256 is required for multi-URL fallback downloads")

    os.makedirs(os.path.dirname(os.path.abspath(dest_path)), exist_ok=True)
    checksum = sha256_fn or sha256_file
    if os.path.isfile(dest_path) and os.path.getsize(dest_path) > 0:
        if not expected_sha256 or checksum(dest_path) == expected_sha256:
            return True
        os.remove(dest_path)

    if len(urls) == 1:
        return _download_single_url(
            urls[0], dest_path, expected_sha256, retries, timeout, user_agent, checksum
        )

    errors: list[str] = []
    for idx, candidate in enumerate(urls):
        has_next = idx + 1 < len(urls)
        try:
            if _download_single_url(
                candidate, dest_path, expected_sha256, retries, timeout, user_agent, checksum
            ):
                return True
            if has_next:
                warn(f"Download source returned HTTP 404: {candidate}; trying fallback...")
        except Exception as exc:  # noqa: BLE001
            errors.append(str(exc))
            if has_next:
                warn(f"Download failed from {candidate}: {exc}; trying fallback...")
    if errors:
        raise RuntimeError(
            f"Failed downloading from all {len(urls)} URL(s): {'; '.join(errors)}"
        )
    return False


def safe_extract_zip(
    archive_path: str,
    dest_dir: str,
    prefix: str = "",
    skip_fn: Callable[[str], bool] | None = None,
    safe_child_fn: Callable[[str, str], str] | None = None,
) -> list[str]:
    """Extract non-directory ZIP members below ``dest_dir`` and return relative paths.

    Only entries matching ``prefix`` and not rejected by ``skip_fn`` are written.
    Archive paths are validated by ``safe_child_fn`` before extraction.
    """
    extracted: list[str] = []
    safe_child = safe_child_fn or ensure_safe_child
    with zipfile.ZipFile(archive_path, "r") as zf:
        for info in zf.infolist():
            name = info.filename.replace("\\", "/")
            if info.is_dir() or name.endswith("/"):
                continue
            if prefix and not name.startswith(prefix):
                continue
            rel = name[len(prefix):] if prefix else name
            rel = rel.lstrip("/")
            if not rel or (skip_fn and skip_fn(rel)):
                continue
            target = safe_child(dest_dir, rel)
            os.makedirs(os.path.dirname(target), exist_ok=True)
            with zf.open(info, "r") as src, open(target, "wb") as dst:
                shutil.copyfileobj(src, dst)
            mode = (info.external_attr >> 16) & 0o777
            if mode & 0o111:
                os.chmod(target, 0o755)
            extracted.append(rel)
    return extracted


def safe_extract_tar(
    archive_path: str,
    dest_dir: str,
    prefix: str = "",
    skip_fn: Callable[[str], bool] | None = None,
    safe_child_fn: Callable[[str, str], str] | None = None,
    strip_fn: Callable[[str], str] | None = None,
) -> list[str]:
    """Extract safe TAR files and directories below ``dest_dir`` in relative order.

    Non-regular files are ignored. Files matching ``prefix`` and not rejected
    by ``skip_fn`` are returned after their destination passes ``safe_child_fn``.
    """
    extracted: list[str] = []
    safe_child = safe_child_fn or ensure_safe_child
    strip = strip_fn or strip_dot_slash
    with tarfile.open(archive_path, "r:*") as tf:
        for member in tf.getmembers():
            raw_name = strip(member.name)
            is_dir_entry = member.isdir() or raw_name.endswith("/")
            if not is_dir_entry and not member.isfile():
                continue
            name = raw_name.rstrip("/")
            if prefix and not name.startswith(prefix.rstrip("/")):
                continue
            rel = name[len(prefix.rstrip("/")):] if prefix else name
            rel = rel.lstrip("/")
            if not rel or (skip_fn and skip_fn(rel)):
                continue
            target = safe_child(dest_dir, rel)
            if is_dir_entry:
                os.makedirs(target, exist_ok=True)
                continue
            os.makedirs(os.path.dirname(target), exist_ok=True)
            src = tf.extractfile(member)
            if src is None:
                continue
            with src, open(target, "wb") as dst:
                shutil.copyfileobj(src, dst)
            if member.mode & 0o111:
                os.chmod(target, 0o755)
            extracted.append(rel)
    return extracted


def ensure_executable(path: str) -> None:
    """Add execute permissions for all users when ``path`` names a file."""
    if os.path.isfile(path):
        st = os.stat(path)
        os.chmod(path, st.st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
