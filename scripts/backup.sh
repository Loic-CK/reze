#!/usr/bin/env bash
set -euo pipefail
umask 077

BACKUP_IMAGE="${REZE_BACKUP_IMAGE:-debian:bookworm-slim@sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e}"
TMP_STATUS=""

cleanup() {
    if [[ -n "$TMP_STATUS" && -e "$TMP_STATUS" ]]; then
        rm -f "$TMP_STATUS"
    fi
}
trap cleanup EXIT

usage() {
    cat <<'EOF'
Usage:
  scripts/backup.sh backup (--source <cstrike_dir> | --volume <docker_volume>) --out <backup_dir> [--keep N] [--helper-image IMAGE] [--encrypt (--passphrase-file <path> | --passphrase-env <VAR>)]
  scripts/backup.sh verify <archive.tar.gz[.enc]> [--passphrase-file <path> | --passphrase-env <VAR>]
  scripts/backup.sh restore <archive.tar.gz[.enc]> --dest <cstrike_dir> [--yes] [--passphrase-file <path> | --passphrase-env <VAR>]

Commands:
  backup   Create an atomic 0600 tar.gz (or authenticated .tar.gz.enc) + .sha256 backup of operator/persistent ReZE paths.
  verify   Verify the .sha256 sidecar and validate archive member safety.
  restore  Verify archive integrity/safety and restore into --dest (refuses overwriting non-empty files without --yes).

Security note:
  Unencrypted backups contain plaintext server.cfg (rcon_password), users.ini,
  and *.secret.json (stored with mode 0600). Use --encrypt with
  --passphrase-file or --passphrase-env (REZEENC1: AES-256-CBC + HMAC-SHA256
  Encrypt-then-MAC, PBKDF2-HMAC-SHA256 600k iter)
  before storing or transferring archives off-host.

Backed-up paths (relative to cstrike/):
  addons/reze/data
  addons/reze/configs/users.ini
  addons/reze/configs/*.local.json
  addons/reze/configs/maps/*.local.json
  addons/reze/configs/custom
  addons/reze/scripts/custom
  server.cfg
  addons/metamod/plugins.ini
EOF
}

fail() {
    echo "[reze-backup] ERROR: $*" >&2
    exit 2
}

run_py() {
    python3 /dev/fd/3 "$@" 3<<'PY'
import contextlib
import fnmatch
import hashlib
import hmac
import os
from pathlib import Path, PurePosixPath
import posixpath
import re
import stat
import subprocess
import sys
import tarfile
import tempfile
import threading
import time

ARCHIVE_PREFIX = "reze-backup-"
ARCHIVE_SUFFIX = ".tar.gz"
ARCHIVE_ENC_SUFFIX = ".tar.gz.enc"
MAX_PASSPHRASE_BYTES = 4096
ENC_MAGIC = b"REZEENC1"
ENC_SALT_LEN = 16
ENC_HEADER_LEN = len(ENC_MAGIC) + ENC_SALT_LEN
ENC_TAG_LEN = 32
ENC_PBKDF2_ITERS = 600_000
MAX_STDERR_BYTES = 16384
CHUNK_SIZE = 65536
ENV_NAME_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
SHA_LINE_RE = re.compile(r"^([0-9a-fA-F]{64}) [ *](.+)$")
STATIC_PATHS = (
    "addons/reze/data",
    "addons/reze/configs/users.ini",
    "addons/reze/configs/custom",
    "addons/reze/scripts/custom",
    "server.cfg",
    "addons/metamod/plugins.ini",
)
GLOB_PATHS = (
    "addons/reze/configs/*.local.json",
    "addons/reze/configs/maps/*.local.json",
)
EXCLUDED_PREFIXES = (
    "addons/reze/data/fastdl",
)
EXCLUDED_PATHS = (
    "addons/reze/data/discord_bot/bot.pid",
    "addons/reze/data/discord_bot/bot.sha256",
    "addons/reze/data/discord_bot/heartbeat.json",
)


def is_excluded_rel(rel: str) -> bool:
    for prefix in EXCLUDED_PREFIXES:
        if rel == prefix or rel.startswith(prefix + "/"):
            return True
    if rel in EXCLUDED_PATHS:
        return True
    if rel.startswith("addons/reze/data/discord_bot/bot.log"):
        return True
    return False


def die(msg: str, code: int = 1) -> None:
    print(f"[reze-backup] ERROR: {msg}", file=sys.stderr)
    raise SystemExit(code)


def is_sensitive_rel(rel: str) -> bool:
    name = PurePosixPath(rel).name
    return name in ("server.cfg", "users.ini") or name.endswith(".secret.json")


def is_allowed_rel(rel: str) -> bool:
    if is_excluded_rel(rel):
        return False
    for static in STATIC_PATHS:
        if rel == static or rel.startswith(static + "/"):
            return True
    for pattern in GLOB_PATHS:
        if fnmatch.fnmatchcase(rel, pattern):
            return True
    return False


def validate_member_path(raw: str, is_dir: bool) -> str:
    if not raw or "\x00" in raw or "\\" in raw:
        die(f"unsafe archive member path: {raw!r}")
    if raw.startswith("/"):
        die(f"absolute archive member path rejected: {raw!r}")
    trimmed = raw.rstrip("/") if is_dir else raw
    if not trimmed:
        die(f"empty archive member path rejected: {raw!r}")
    parts = trimmed.split("/")
    if any(part in ("", ".", "..") for part in parts):
        die(f"unsafe archive member path rejected: {raw!r}")
    norm = posixpath.normpath(trimmed)
    if norm.startswith("/") or norm == ".." or norm.startswith("../"):
        die(f"traversal archive member path rejected: {raw!r}")
    return norm


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as fh:
        while True:
            chunk = fh.read(1024 * 1024)
            if not chunk:
                break
            digest.update(chunk)
    return digest.hexdigest()


def write_file_atomic(target: Path, data: bytes, mode: int = 0o600) -> None:
    fd, tmp_name = tempfile.mkstemp(prefix=f".{target.name}.", suffix=".tmp", dir=str(target.parent))
    tmp_path = Path(tmp_name)
    try:
        os.fchmod(fd, mode)
        with os.fdopen(fd, "wb") as fh:
            fh.write(data)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp_path, target)
    except Exception:
        try:
            tmp_path.unlink(missing_ok=True)
        except OSError:
            pass
        raise


def load_passphrase(mode: str, value: str) -> bytes | None:
    if not mode:
        return None
    if mode == "file":
        path = Path(value)
        try:
            st = os.lstat(path)
        except OSError as exc:
            die(f"cannot access passphrase file {path}: {exc}")
        if stat.S_ISLNK(st.st_mode) or not stat.S_ISREG(st.st_mode):
            die(f"passphrase file must be a regular non-symlink file: {path}")
        if (stat.S_IMODE(st.st_mode) & 0o077) != 0:
            print(f"[reze-backup] WARNING: passphrase file {path} has loose permissions; chmod 600 recommended", file=sys.stderr)
        flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
        with os.fdopen(os.open(path, flags), "rb") as fh:
            raw = fh.read(MAX_PASSPHRASE_BYTES + 1)
    elif mode == "env":
        if not ENV_NAME_RE.match(value):
            die(f"invalid passphrase environment variable name: {value!r}")
        text = os.environ.get(value, "")
        if not text:
            die(f"passphrase environment variable {value!r} is unset or empty")
        raw = text.encode("utf-8")
    else:
        die(f"unsupported passphrase source: {mode!r}")
    if len(raw) > MAX_PASSPHRASE_BYTES:
        die("passphrase exceeds maximum allowed length")
    if raw.endswith(b"\r\n"):
        raw = raw[:-2]
    elif raw.endswith(b"\n"):
        raw = raw[:-1]
    if not raw or any(b in raw for b in (b"\x00", b"\n", b"\r")):
        die("passphrase must be non-empty single-line text without NUL bytes")
    return raw


def make_pass_pipe(passphrase: bytes) -> int:
    r_fd, w_fd = os.pipe()
    data = passphrase + b"\n"
    try:
        view = memoryview(data)
        sent = 0
        while sent < len(view):
            sent += os.write(w_fd, view[sent:])
    except Exception:
        os.close(r_fd)
        raise
    finally:
        os.close(w_fd)
    return r_fd


def derive_backup_keys(passphrase: bytes, salt: bytes) -> tuple[bytes, bytes]:
    master = hashlib.pbkdf2_hmac("sha256", passphrase, salt, ENC_PBKDF2_ITERS, dklen=32)
    enc = hmac.new(master, b"reze-backup-v1-enc", hashlib.sha256).digest().hex().encode("ascii")
    mac = hmac.new(master, b"reze-backup-v1-mac", hashlib.sha256).digest()
    return enc, mac


def openssl_enc_cmd(decrypt: bool, salt: bytes, r_fd: int) -> list[str]:
    mode = ["-d"] if decrypt else []
    return ["openssl", "enc", *mode, "-aes-256-cbc", "-pbkdf2", "-iter", "1", "-md", "sha256", "-S", salt[8:16].hex(), "-pass", f"fd:{r_fd}"]


def start_stderr_drain(stream) -> tuple[threading.Thread, bytearray]:
    buf = bytearray()

    def _drain() -> None:
        if stream is None:
            return
        try:
            while (chunk := stream.read(CHUNK_SIZE)):
                rem = MAX_STDERR_BYTES - len(buf)
                if rem > 0:
                    buf.extend(chunk[:rem])
        except OSError:
            pass
        finally:
            with contextlib.suppress(OSError):
                stream.close()

    t = threading.Thread(target=_drain, daemon=True)
    t.start()
    return t, buf


def verify_and_open_encrypted(archive_path: Path, passphrase: bytes):
    try:
        fh = os.fdopen(os.open(archive_path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)), "rb")
    except OSError as exc:
        die(f"cannot open encrypted archive: {exc}")
    try:
        st = os.fstat(fh.fileno())
        if not stat.S_ISREG(st.st_mode):
            die("decryption failed: encrypted archive must be a regular file")
        header = fh.read(ENC_HEADER_LEN)
        if len(header) >= len(ENC_MAGIC) and not header.startswith(ENC_MAGIC):
            die("decryption failed: unsupported encrypted archive format (expected REZEENC1)")
        ct_len = st.st_size - ENC_HEADER_LEN - ENC_TAG_LEN
        if len(header) != ENC_HEADER_LEN or ct_len <= 0 or (ct_len % 16) != 0:
            die("decryption failed: invalid or truncated encrypted archive")
        salt = header[len(ENC_MAGIC):]
        enc_secret, mac_key = derive_backup_keys(passphrase, salt)
        mac = hmac.new(mac_key, header, hashlib.sha256)
        remaining = ct_len
        while remaining > 0:
            chunk = fh.read(min(CHUNK_SIZE, remaining))
            if not chunk:
                die("decryption failed: invalid or truncated encrypted archive")
            mac.update(chunk)
            remaining -= len(chunk)
        tag = fh.read(ENC_TAG_LEN)
        if len(tag) != ENC_TAG_LEN or not hmac.compare_digest(mac.digest(), tag):
            die("decryption failed: authentication failed (wrong passphrase or tampered archive)")
        fh.seek(ENC_HEADER_LEN)
        return fh, salt, ct_len, enc_secret
    except BaseException:
        fh.close()
        raise


def reap_process(proc: subprocess.Popen[bytes] | None, threads: list[threading.Thread], terminate: bool) -> int | None:
    if proc is not None and terminate and proc.poll() is None:
        with contextlib.suppress(OSError):
            proc.terminate()
    for t in threads:
        t.join(timeout=5)
    if proc is None:
        return None
    try:
        return proc.wait(timeout=5)
    except subprocess.TimeoutExpired:
        with contextlib.suppress(OSError):
            proc.kill()
        return proc.wait()


def spawn_openssl(decrypt: bool, salt: bytes, enc_secret: bytes) -> subprocess.Popen[bytes]:
    r_fd = make_pass_pipe(enc_secret)
    try:
        return subprocess.Popen(
            openssl_enc_cmd(decrypt, salt, r_fd),
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, pass_fds=(r_fd,),
        )
    finally:
        os.close(r_fd)


def check_stream_status(status_file: str) -> None:
    if not status_file:
        return
    try:
        raw = Path(status_file).read_text(encoding="utf-8").strip()
    except OSError as exc:
        die(f"failed to read docker stream exit status: {exc}")
    if not raw or not raw.isdigit():
        die("docker volume stream did not report a valid exit status")
    rc = int(raw)
    if rc != 0:
        die(f"docker volume stream failed with exit code {rc}")


@contextlib.contextmanager
def open_archive_tar(archive_path: Path, passphrase: bytes | None):
    if passphrase is None:
        with tarfile.open(archive_path, mode="r:gz") as tf:
            yield tf
        return
    fh, salt, ct_len, enc_secret = verify_and_open_encrypted(archive_path, passphrase)
    stop_evt = threading.Event()
    feed_err: list[BaseException] = []
    proc: subprocess.Popen[bytes] | None = None
    threads: list[threading.Thread] = []
    clean_exit = False
    try:
        proc = spawn_openssl(True, salt, enc_secret)
        assert proc.stdin is not None and proc.stdout is not None
        threads.append(start_stderr_drain(proc.stderr)[0])

        def _feed_stdin() -> None:
            remaining = ct_len
            try:
                while remaining > 0 and not stop_evt.is_set():
                    chunk = fh.read(min(CHUNK_SIZE, remaining))
                    if not chunk:
                        raise EOFError("encrypted archive truncated during read")
                    proc.stdin.write(chunk)
                    remaining -= len(chunk)
            except (BrokenPipeError, OSError) as exc:
                if not stop_evt.is_set() and proc.poll() is None:
                    feed_err.append(exc)
            except BaseException as exc:
                feed_err.append(exc)
            finally:
                with contextlib.suppress(OSError):
                    proc.stdin.close()

        stdin_t = threading.Thread(target=_feed_stdin, daemon=True)
        stdin_t.start()
        threads.append(stdin_t)
        try:
            with tarfile.open(fileobj=proc.stdout, mode="r|gz") as tf:
                yield tf
            while proc.stdout.read(CHUNK_SIZE):
                pass
            clean_exit = True
        except (tarfile.TarError, EOFError, OSError):
            stop_evt.set()
            with contextlib.suppress(OSError):
                proc.stdout.close()
            rc = reap_process(proc, threads, terminate=False)
            proc = None
            if rc != 0:
                die("decryption failed: openssl exited with error")
            raise
    finally:
        stop_evt.set()
        if proc is not None and proc.stdout is not None and not proc.stdout.closed:
            with contextlib.suppress(OSError):
                proc.stdout.close()
        rc = reap_process(proc, threads, terminate=not clean_exit)
        fh.close()
    if clean_exit and (rc != 0 or feed_err):
        die("decryption failed: openssl exited with error")


def next_archive_path(out_dir: Path, suffix: str = ARCHIVE_SUFFIX) -> Path:
    stamp = time.strftime("%Y%m%dT%H%M%SZ", time.gmtime())
    candidate = out_dir / f"{ARCHIVE_PREFIX}{stamp}{suffix}"
    if not candidate.exists() and not Path(f"{candidate}.sha256").exists():
        return candidate
    for idx in range(1, 1000):
        candidate = out_dir / f"{ARCHIVE_PREFIX}{stamp}-{idx:02d}{suffix}"
        if not candidate.exists() and not Path(f"{candidate}.sha256").exists():
            return candidate
    die("could not allocate unique backup archive filename")


def collect_source_entries(source_dir: Path) -> list[tuple[str, Path, bool]]:
    entries: dict[str, tuple[Path, bool]] = {}

    def add_path(rel_path: str, full_path: Path) -> None:
        if is_excluded_rel(rel_path):
            return
        try:
            st = os.lstat(full_path)
        except FileNotFoundError:
            return
        if stat.S_ISLNK(st.st_mode):
            print(f"[reze-backup] WARNING: skipping symlink: {rel_path}", file=sys.stderr)
            return
        if stat.S_ISREG(st.st_mode):
            entries[rel_path] = (full_path, False)
            return
        if stat.S_ISDIR(st.st_mode):
            entries[rel_path] = (full_path, True)
            for child in sorted(full_path.iterdir(), key=lambda p: p.name):
                add_path(f"{rel_path}/{child.name}", child)
            return
        print(f"[reze-backup] WARNING: skipping special file: {rel_path}", file=sys.stderr)

    for rel in STATIC_PATHS:
        target = source_dir / rel
        if target.exists() or target.is_symlink():
            add_path(rel, target)

    for pattern in GLOB_PATHS:
        parent_rel, glob_pat = pattern.rsplit("/", 1)
        parent = source_dir / parent_rel
        if not parent.is_dir() or parent.is_symlink():
            continue
        for child in sorted(parent.iterdir(), key=lambda p: p.name):
            if fnmatch.fnmatchcase(child.name, glob_pat):
                add_path(f"{parent_rel}/{child.name}", child)

    return [(rel, info[0], info[1]) for rel, info in sorted(entries.items())]


def prune_old_backups(out_dir: Path, keep: int) -> None:
    if keep <= 0:
        return
    archives = [
        p
        for p in out_dir.iterdir()
        if p.name.startswith(ARCHIVE_PREFIX)
        and (p.name.endswith(ARCHIVE_SUFFIX) or p.name.endswith(ARCHIVE_ENC_SUFFIX))
        and p.is_file()
        and not p.is_symlink()
    ]
    archives.sort(key=lambda p: (p.stat().st_mtime_ns, p.name), reverse=True)
    for stale in archives[keep:]:
        stale.unlink(missing_ok=True)
        Path(f"{stale}.sha256").unlink(missing_ok=True)
        print(f"[reze-backup] Pruned old backup: {stale.name}")


def finalize_backup(
    out_dir: Path,
    write_members,
    keep: int,
    passphrase: bytes | None = None,
    status_file: str = "",
) -> None:
    if passphrase is None:
        print(
            "[reze-backup] WARNING: creating unencrypted archive (contains plaintext "
            "server.cfg, users.ini, *.secret.json; mode 0600). Use --encrypt for off-host storage.",
            file=sys.stderr,
        )
    out_dir.mkdir(parents=True, exist_ok=True)
    suffix = ARCHIVE_ENC_SUFFIX if passphrase is not None else ARCHIVE_SUFFIX
    archive_path = next_archive_path(out_dir, suffix)
    sha_path = Path(f"{archive_path}.sha256")
    fd, tmp_name = tempfile.mkstemp(prefix=f".{archive_path.name}.", suffix=".tmp", dir=str(out_dir))
    tmp_path = Path(tmp_name)
    proc: subprocess.Popen[bytes] | None = None
    enc_threads: list[threading.Thread] = []
    try:
        os.fchmod(fd, 0o600)
        with os.fdopen(fd, "wb") as raw_fh:
            if passphrase is None:
                with tarfile.open(fileobj=raw_fh, mode="w:gz", format=tarfile.PAX_FORMAT) as tf:
                    count = write_members(tf)
            else:
                salt = os.urandom(ENC_SALT_LEN)
                enc_secret, mac_key = derive_backup_keys(passphrase, salt)
                header = ENC_MAGIC + salt
                raw_fh.write(header)
                mac = hmac.new(mac_key, header, hashlib.sha256)
                pump_err: list[BaseException] = []
                proc = spawn_openssl(False, salt, enc_secret)
                assert proc.stdin is not None and proc.stdout is not None
                enc_threads.append(start_stderr_drain(proc.stderr)[0])

                def _pump_stdout() -> None:
                    try:
                        while (chunk := proc.stdout.read(CHUNK_SIZE)):
                            mac.update(chunk)
                            raw_fh.write(chunk)
                    except BaseException as exc:
                        pump_err.append(exc)
                    finally:
                        with contextlib.suppress(OSError):
                            proc.stdout.close()

                stdout_t = threading.Thread(target=_pump_stdout, daemon=True)
                stdout_t.start()
                enc_threads.append(stdout_t)
                with tarfile.open(fileobj=proc.stdin, mode="w|gz", format=tarfile.PAX_FORMAT) as tf:
                    count = write_members(tf)
                proc.stdin.close()
                rc = reap_process(proc, enc_threads, terminate=False)
                proc = None
                enc_threads.clear()
                if pump_err:
                    raise pump_err[0]
                if rc != 0:
                    die("openssl encryption failed")
                raw_fh.write(mac.digest())
            check_stream_status(status_file)
            raw_fh.flush()
            os.fsync(raw_fh.fileno())
        digest = sha256_file(tmp_path)
        os.replace(tmp_path, archive_path)
        write_file_atomic(sha_path, f"{digest}  {archive_path.name}\n".encode("utf-8"), mode=0o600)
    except BaseException:
        if proc is not None and proc.stdin is not None and not proc.stdin.closed:
            with contextlib.suppress(OSError):
                proc.stdin.close()
        reap_process(proc, enc_threads, terminate=True)
        with contextlib.suppress(OSError):
            tmp_path.unlink(missing_ok=True)
        raise
    prune_old_backups(out_dir, keep)
    print(f"[reze-backup] Created {archive_path} ({count} entries)")
    print(f"[reze-backup] SHA-256: {digest}")


def cmd_backup_dir(source_arg: str, out_arg: str, keep: int, passphrase: bytes | None = None) -> None:
    source_dir = Path(source_arg)
    if not source_dir.exists() or not source_dir.is_dir():
        die(f"source directory does not exist: {source_dir}")
    out_dir = Path(out_arg)
    entries = collect_source_entries(source_dir)

    def write_members(tf: tarfile.TarFile) -> int:
        written = 0
        for rel, full_path, is_dir in entries:
            if is_dir:
                ti = tarfile.TarInfo(name=rel)
                ti.type = tarfile.DIRTYPE
                st = os.lstat(full_path)
                ti.mode = stat.S_IMODE(st.st_mode) & 0o755
                ti.mtime = int(st.st_mtime)
                ti.uid = 0
                ti.gid = 0
                tf.addfile(ti)
                written += 1
                continue
            flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
            try:
                ffd = os.open(full_path, flags)
            except OSError as exc:
                print(f"[reze-backup] WARNING: skipping unreadable file {rel}: {exc}", file=sys.stderr)
                continue
            with os.fdopen(ffd, "rb") as fh:
                st = os.fstat(fh.fileno())
                if not stat.S_ISREG(st.st_mode):
                    print(f"[reze-backup] WARNING: skipping non-regular file: {rel}", file=sys.stderr)
                    continue
                ti = tarfile.TarInfo(name=rel)
                ti.type = tarfile.REGTYPE
                ti.size = st.st_size
                ti.mtime = int(st.st_mtime)
                ti.mode = 0o600 if is_sensitive_rel(rel) else (stat.S_IMODE(st.st_mode) & 0o755)
                ti.uid = 0
                ti.gid = 0
                tf.addfile(ti, fh)
                written += 1
        return written

    finalize_backup(out_dir, write_members, keep, passphrase=passphrase)


def cmd_backup_tar(
    stream_file: str,
    out_arg: str,
    keep: int,
    status_file: str = "",
    passphrase: bytes | None = None,
) -> None:
    out_dir = Path(out_arg)

    def _copy_stream(tf_in: tarfile.TarFile, tf_out: tarfile.TarFile) -> int:
        written = 0
        seen: set[str] = set()
        for member in tf_in:
            if not (member.isreg() or member.isdir()):
                print(f"[reze-backup] WARNING: skipping non-file/dir member: {member.name}", file=sys.stderr)
                continue
            raw = member.name
            while raw.startswith("./"):
                raw = raw[2:]
            if raw in ("", "."):
                continue
            rel = validate_member_path(raw, member.isdir())
            if not is_allowed_rel(rel) or rel in seen:
                continue
            seen.add(rel)
            ti = tarfile.TarInfo(name=rel)
            ti.mtime = int(member.mtime)
            ti.uid = 0
            ti.gid = 0
            if member.isdir():
                ti.type = tarfile.DIRTYPE
                ti.mode = (member.mode & 0o755) or 0o700
                tf_out.addfile(ti)
            else:
                src_fh = tf_in.extractfile(member)
                if src_fh is None:
                    continue
                ti.type = tarfile.REGTYPE
                ti.size = member.size
                ti.mode = 0o600 if is_sensitive_rel(rel) else (member.mode & 0o755)
                with src_fh:
                    tf_out.addfile(ti, src_fh)
            written += 1
        return written

    def write_members(tf_out: tarfile.TarFile) -> int:
        try:
            if stream_file == "-":
                with tarfile.open(fileobj=sys.stdin.buffer, mode="r|") as tf_in:
                    written = _copy_stream(tf_in, tf_out)
                while sys.stdin.buffer.read(65536):
                    pass
                return written
            with open(stream_file, "rb") as in_fh:
                with tarfile.open(fileobj=in_fh, mode="r|") as tf_in:
                    return _copy_stream(tf_in, tf_out)
        except (tarfile.TarError, EOFError, OSError) as exc:
            if stream_file == "-":
                while sys.stdin.buffer.read(65536):
                    pass
            check_stream_status(status_file)
            die(f"invalid tar stream: {exc}")

    finalize_backup(out_dir, write_members, keep, passphrase=passphrase, status_file=status_file)


def verify_archive(archive_path: Path, passphrase: bytes | None = None) -> list[tuple[str, bool, int]]:
    if not archive_path.exists() or archive_path.is_symlink() or not archive_path.is_file():
        die(f"archive must be an existing regular file: {archive_path}")
    is_enc = archive_path.name.endswith(ARCHIVE_ENC_SUFFIX)
    if is_enc and passphrase is None:
        die("encrypted archive requires --passphrase-file or --passphrase-env")
    if not is_enc and passphrase is not None:
        die("passphrase options apply only to encrypted (.tar.gz.enc) archives")
    sha_path = Path(f"{archive_path}.sha256")
    if not sha_path.exists() or sha_path.is_symlink() or not sha_path.is_file():
        die(f"missing checksum sidecar: {sha_path}")

    raw_lines = [line.strip() for line in sha_path.read_text(encoding="utf-8").splitlines() if line.strip()]
    if len(raw_lines) != 1:
        die(f"invalid checksum sidecar format: {sha_path}")
    match = SHA_LINE_RE.match(raw_lines[0])
    if not match:
        die(f"malformed checksum sidecar entry: {sha_path}")
    expected_hex, expected_name = match.group(1).lower(), match.group(2)
    if expected_name != archive_path.name:
        die(f"checksum filename mismatch: sidecar lists {expected_name!r}, expected {archive_path.name!r}")

    actual_hex = sha256_file(archive_path)
    if not hmac.compare_digest(actual_hex, expected_hex):
        die(f"SHA-256 mismatch for {archive_path.name}: expected {expected_hex}, got {actual_hex}")

    seen_types: dict[str, bool] = {}
    validated: list[tuple[str, bool, int]] = []
    try:
        with open_archive_tar(archive_path, passphrase) as tf:
            for member in tf:
                if not (member.isreg() or member.isdir()):
                    die(f"unsafe tar member type ({member.type!r}) for {member.name!r}")
                norm = validate_member_path(member.name, member.isdir())
                prev = seen_types.get(norm)
                if prev is not None:
                    if prev != member.isdir():
                        die(f"conflicting archive member type for {norm!r}")
                    die(f"duplicate archive member {norm!r}")
                seen_types[norm] = member.isdir()
                if member.isreg():
                    stream = tf.extractfile(member)
                    if stream is None:
                        die(f"cannot read archive member {norm!r}")
                    with stream:
                        while stream.read(65536):
                            pass
                validated.append((norm, member.isdir(), member.mode))
    except (tarfile.TarError, EOFError, OSError) as exc:
        die(f"corrupt archive {archive_path.name}: {exc}")
    return validated


def cmd_verify(archive_arg: str, passphrase: bytes | None = None) -> None:
    archive_path = Path(archive_arg)
    members = verify_archive(archive_path, passphrase=passphrase)
    print(f"[reze-backup] Verified {archive_path.name} ({len(members)} safe entries, SHA-256 OK)")


def assert_no_symlink_in_chain(base: Path, rel: str) -> None:
    cur = base
    for part in PurePosixPath(rel).parts:
        cur = cur / part
        if cur.is_symlink():
            die(f"refusing to traverse or overwrite symlink in destination: {cur}")


def cmd_restore(
    archive_arg: str,
    dest_arg: str,
    assume_yes: bool,
    passphrase: bytes | None = None,
) -> None:
    if not dest_arg or "\x00" in dest_arg:
        die("destination path must not be empty")
    raw_dest = Path(dest_arg)
    if raw_dest.is_symlink():
        die(f"refusing to restore into symlink destination: {raw_dest}")
    resolved_dest = Path(os.path.abspath(dest_arg))
    if str(resolved_dest) == "/" or len(resolved_dest.parts) <= 1:
        die(f"refusing to restore into root destination: {resolved_dest}")
    if resolved_dest.exists() and not resolved_dest.is_dir():
        die(f"destination exists and is not a directory: {resolved_dest}")

    archive_path = Path(archive_arg)
    members = verify_archive(archive_path, passphrase=passphrase)

    # Pre-flight symlink and overwrite checks before mutating destination.
    conflicts: list[str] = []
    if resolved_dest.exists():
        for rel, is_dir, _ in members:
            assert_no_symlink_in_chain(resolved_dest, rel)
            target = resolved_dest / rel
            if target.exists():
                if is_dir and not target.is_dir():
                    die(f"cannot replace non-directory with directory: {target}")
                if not is_dir:
                    if target.is_dir():
                        die(f"cannot replace directory with file: {target}")
                    if target.stat().st_size > 0 and not assume_yes:
                        conflicts.append(rel)
    if conflicts:
        sample = ", ".join(conflicts[:5])
        more = f" (+{len(conflicts) - 5} more)" if len(conflicts) > 5 else ""
        die(f"destination has non-empty file(s) ({sample}{more}); re-run with --yes to overwrite")

    dest_existed = resolved_dest.exists()
    resolved_dest.mkdir(parents=True, exist_ok=True)
    if not dest_existed:
        os.chmod(resolved_dest, 0o700)

    staged: list[Path] = []
    try:
        with open_archive_tar(archive_path, passphrase) as tf:
            for member in tf:
                rel = validate_member_path(member.name, member.isdir())
                assert_no_symlink_in_chain(resolved_dest, rel)
                target = resolved_dest / rel
                if member.isdir():
                    target.mkdir(parents=True, exist_ok=True)
                    os.chmod(target, (member.mode & 0o755) or 0o700)
                    continue
                target.parent.mkdir(parents=True, exist_ok=True)
                if "/" in rel:
                    assert_no_symlink_in_chain(resolved_dest, str(PurePosixPath(rel).parent))
                final_mode = 0o600 if is_sensitive_rel(rel) else (member.mode & 0o755)
                src = tf.extractfile(member)
                if src is None:
                    die(f"cannot extract archive member: {rel}")
                fd, tmp_name = tempfile.mkstemp(prefix=f".{target.name}.", suffix=".restore", dir=str(target.parent))
                tmp_path = Path(tmp_name)
                staged.append(tmp_path)
                os.fchmod(fd, final_mode)
                with src, os.fdopen(fd, "wb") as out_fh:
                    while True:
                        chunk = src.read(65536)
                        if not chunk:
                            break
                        out_fh.write(chunk)
                    out_fh.flush()
                    os.fsync(out_fh.fileno())
                assert_no_symlink_in_chain(resolved_dest, rel)
                os.replace(tmp_path, target)
                staged.pop()
                # Re-assert mode after replace for sensitive files.
                if is_sensitive_rel(rel):
                    os.chmod(target, 0o600)
    except BaseException:
        for leftover in staged:
            try:
                leftover.unlink(missing_ok=True)
            except OSError:
                pass
        raise

    print(f"[reze-backup] Restored {len(members)} entries from {archive_path.name} to {resolved_dest}")


def main(argv: list[str]) -> None:
    cmd = argv[0]
    if cmd == "backup-dir":
        passphrase = load_passphrase(argv[4], argv[5]) if len(argv) >= 6 else None
        cmd_backup_dir(argv[1], argv[2], int(argv[3]), passphrase=passphrase)
    elif cmd == "backup-tar":
        status_file = argv[4] if len(argv) >= 5 else ""
        passphrase = load_passphrase(argv[5], argv[6]) if len(argv) >= 7 else None
        cmd_backup_tar(argv[1], argv[2], int(argv[3]), status_file=status_file, passphrase=passphrase)
    elif cmd == "verify":
        passphrase = load_passphrase(argv[2], argv[3]) if len(argv) >= 4 else None
        cmd_verify(argv[1], passphrase=passphrase)
    elif cmd == "restore":
        passphrase = load_passphrase(argv[4], argv[5]) if len(argv) >= 6 else None
        cmd_restore(argv[1], argv[2], argv[3] == "1", passphrase=passphrase)
    else:
        die(f"unknown internal command: {cmd}", 2)


if __name__ == "__main__":
    main(sys.argv[1:])
PY
}

set_pass_opt() {
    local mode="$1" val="$2"
    [[ -z "$PASS_MODE" ]] || fail "--passphrase-file and --passphrase-env cannot be used together"
    PASS_MODE="$mode"
    PASS_VAL="$val"
}

[[ $# -ge 1 ]] || { usage >&2; exit 2; }
SUBCMD="$1"
shift

case "$SUBCMD" in
    backup)
        SOURCE_DIR=""; VOLUME=""; OUT_DIR=""; KEEP=0; ENCRYPT=0; PASS_MODE=""; PASS_VAL=""
        while [[ $# -gt 0 ]]; do
            case "$1" in
                --source) [[ $# -ge 2 ]] || fail "--source requires a value"; SOURCE_DIR="$2"; shift 2 ;;
                --volume) [[ $# -ge 2 ]] || fail "--volume requires a value"; VOLUME="$2"; shift 2 ;;
                --out) [[ $# -ge 2 ]] || fail "--out requires a value"; OUT_DIR="$2"; shift 2 ;;
                --keep)
                    [[ $# -ge 2 ]] || fail "--keep requires a value"
                    [[ "$2" =~ ^[0-9]+$ ]] || fail "--keep must be a positive integer"
                    KEEP="$((10#$2))"
                    (( KEEP >= 1 )) || fail "--keep must be >= 1"
                    shift 2
                    ;;
                --helper-image) [[ $# -ge 2 ]] || fail "--helper-image requires a value"; BACKUP_IMAGE="$2"; shift 2 ;;
                --encrypt) ENCRYPT=1; shift ;;
                --passphrase-file) [[ $# -ge 2 ]] || fail "--passphrase-file requires a value"; set_pass_opt file "$2"; shift 2 ;;
                --passphrase-env) [[ $# -ge 2 ]] || fail "--passphrase-env requires a value"; set_pass_opt env "$2"; shift 2 ;;
                -h|--help) usage; exit 0 ;;
                *) fail "unknown backup option '$1'" ;;
            esac
        done
        [[ -n "$OUT_DIR" ]] || fail "--out is required"
        if [[ -n "$SOURCE_DIR" && -n "$VOLUME" ]]; then
            fail "--source and --volume cannot be used together"
        fi
        if [[ -z "$SOURCE_DIR" && -z "$VOLUME" ]]; then
            fail "one of --source or --volume is required"
        fi
        if (( ENCRYPT == 1 )); then
            [[ -n "$PASS_MODE" ]] || fail "--encrypt requires --passphrase-file or --passphrase-env"
            command -v openssl >/dev/null 2>&1 || fail "openssl is required for --encrypt"
        elif [[ -n "$PASS_MODE" ]]; then
            fail "--passphrase-file/--passphrase-env require --encrypt"
        fi
        command -v python3 >/dev/null 2>&1 || fail "python3 is required"
        if [[ -n "$SOURCE_DIR" ]]; then
            run_py backup-dir "$SOURCE_DIR" "$OUT_DIR" "$KEEP" "$PASS_MODE" "$PASS_VAL"
        else
            [[ "$VOLUME" =~ ^[a-zA-Z0-9][a-zA-Z0-9_.-]*$ ]] || fail "invalid Docker volume name '$VOLUME'"
            command -v docker >/dev/null 2>&1 || fail "docker is required for --volume"
            docker volume inspect "$VOLUME" >/dev/null 2>&1 || fail "Docker volume not found: $VOLUME"
            mkdir -p "$OUT_DIR"
            TMP_STATUS="$(mktemp "$OUT_DIR/.reze-volume-status.XXXXXX")"
            {
                if docker run --rm --read-only --network none --cap-drop ALL --cap-add DAC_READ_SEARCH --security-opt no-new-privileges \
                    --mount "type=volume,source=$VOLUME,target=/source,readonly" \
                    "$BACKUP_IMAGE" sh -c '
                        set -eu
                        root="/source/hlds/cstrike"
                        [ -d "$root" ] || { echo "cstrike directory missing in volume: $root" >&2; exit 2; }
                        cd "$root"
                        set --
                        for p in addons/reze/data addons/reze/configs/users.ini addons/reze/configs/custom addons/reze/scripts/custom server.cfg addons/metamod/plugins.ini; do
                            [ -e "$p" ] && set -- "$@" "$p"
                        done
                        for p in addons/reze/configs/*.local.json addons/reze/configs/maps/*.local.json; do
                            [ -e "$p" ] && set -- "$@" "$p"
                        done
                        if [ "$#" -gt 0 ]; then
                            exec tar \
                                --exclude="addons/reze/data/fastdl" \
                                --exclude="addons/reze/data/fastdl/*" \
                                --exclude="addons/reze/data/discord_bot/bot.pid" \
                                --exclude="addons/reze/data/discord_bot/bot.sha256" \
                                --exclude="addons/reze/data/discord_bot/bot.log*" \
                                --exclude="addons/reze/data/discord_bot/heartbeat.json" \
                                -cf - -- "$@"
                        fi
                        exec tar -cf - -T /dev/null
                    '; then
                    rc=0
                else
                    rc=$?
                fi
                printf '%s\n' "$rc" >"$TMP_STATUS"
            } | run_py backup-tar - "$OUT_DIR" "$KEEP" "$TMP_STATUS" "$PASS_MODE" "$PASS_VAL"
        fi
        ;;
    verify)
        ARCHIVE=""; PASS_MODE=""; PASS_VAL=""
        while [[ $# -gt 0 ]]; do
            case "$1" in
                --passphrase-file) [[ $# -ge 2 ]] || fail "--passphrase-file requires a value"; set_pass_opt file "$2"; shift 2 ;;
                --passphrase-env) [[ $# -ge 2 ]] || fail "--passphrase-env requires a value"; set_pass_opt env "$2"; shift 2 ;;
                -h|--help) usage; exit 0 ;;
                -*) fail "unknown verify option '$1'" ;;
                *) [[ -z "$ARCHIVE" ]] || fail "unexpected extra argument '$1'"; ARCHIVE="$1"; shift ;;
            esac
        done
        [[ -n "$ARCHIVE" ]] || fail "usage: scripts/backup.sh verify <archive.tar.gz[.enc]> [--passphrase-file <path> | --passphrase-env <VAR>]"
        command -v python3 >/dev/null 2>&1 || fail "python3 is required"
        if [[ -n "$PASS_MODE" ]]; then
            command -v openssl >/dev/null 2>&1 || fail "openssl is required for encrypted archives"
        fi
        run_py verify "$ARCHIVE" "$PASS_MODE" "$PASS_VAL"
        ;;
    restore)
        ARCHIVE=""; DEST_DIR=""; ASSUME_YES=0; PASS_MODE=""; PASS_VAL=""
        while [[ $# -gt 0 ]]; do
            case "$1" in
                --dest) [[ $# -ge 2 ]] || fail "--dest requires a value"; DEST_DIR="$2"; shift 2 ;;
                --yes) ASSUME_YES=1; shift ;;
                --passphrase-file) [[ $# -ge 2 ]] || fail "--passphrase-file requires a value"; set_pass_opt file "$2"; shift 2 ;;
                --passphrase-env) [[ $# -ge 2 ]] || fail "--passphrase-env requires a value"; set_pass_opt env "$2"; shift 2 ;;
                -h|--help) usage; exit 0 ;;
                -*) fail "unknown restore option '$1'" ;;
                *) [[ -z "$ARCHIVE" ]] || fail "unexpected extra argument '$1'"; ARCHIVE="$1"; shift ;;
            esac
        done
        [[ -n "$ARCHIVE" ]] || fail "archive path is required"
        [[ -n "$DEST_DIR" ]] || fail "--dest is required"
        command -v python3 >/dev/null 2>&1 || fail "python3 is required"
        if [[ -n "$PASS_MODE" ]]; then
            command -v openssl >/dev/null 2>&1 || fail "openssl is required for encrypted archives"
        fi
        run_py restore "$ARCHIVE" "$DEST_DIR" "$ASSUME_YES" "$PASS_MODE" "$PASS_VAL"
        ;;
    -h|--help)
        usage
        exit 0
        ;;
    *)
        fail "unknown command '$SUBCMD' (expected backup|verify|restore)"
        ;;
esac
