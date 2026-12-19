#!/usr/bin/env bash
set -euo pipefail
umask 077

BACKUP_IMAGE="${REZE_BACKUP_IMAGE:-debian:bookworm-slim@sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e}"
TMP_STREAM=""

cleanup() {
    if [[ -n "$TMP_STREAM" && -e "$TMP_STREAM" ]]; then
        rm -f "$TMP_STREAM"
    fi
}
trap cleanup EXIT

usage() {
    cat <<'EOF'
Usage:
  scripts/backup.sh backup (--source <cstrike_dir> | --volume <docker_volume>) --out <backup_dir> [--keep N] [--helper-image IMAGE]
  scripts/backup.sh verify <archive.tar.gz>
  scripts/backup.sh restore <archive.tar.gz> --dest <cstrike_dir> [--yes]

Commands:
  backup   Create an atomic 0600 tar.gz + .sha256 backup of operator/persistent ReZE paths.
  verify   Verify the .sha256 sidecar and validate archive member safety.
  restore  Verify archive integrity/safety and restore into --dest (refuses overwriting non-empty files without --yes).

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
    python3 - "$@" <<'PY'
import fnmatch
import hashlib
import hmac
import os
from pathlib import Path, PurePosixPath
import posixpath
import re
import stat
import sys
import tarfile
import tempfile
import time

ARCHIVE_PREFIX = "reze-backup-"
ARCHIVE_SUFFIX = ".tar.gz"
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


def next_archive_path(out_dir: Path) -> Path:
    stamp = time.strftime("%Y%m%dT%H%M%SZ", time.gmtime())
    candidate = out_dir / f"{ARCHIVE_PREFIX}{stamp}{ARCHIVE_SUFFIX}"
    if not candidate.exists() and not Path(f"{candidate}.sha256").exists():
        return candidate
    for idx in range(1, 1000):
        candidate = out_dir / f"{ARCHIVE_PREFIX}{stamp}-{idx:02d}{ARCHIVE_SUFFIX}"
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
        and p.name.endswith(ARCHIVE_SUFFIX)
        and p.is_file()
        and not p.is_symlink()
    ]
    archives.sort(key=lambda p: (p.stat().st_mtime_ns, p.name), reverse=True)
    for stale in archives[keep:]:
        stale.unlink(missing_ok=True)
        Path(f"{stale}.sha256").unlink(missing_ok=True)
        print(f"[reze-backup] Pruned old backup: {stale.name}")


def finalize_backup(out_dir: Path, write_members, keep: int) -> None:
    out_dir.mkdir(parents=True, exist_ok=True)
    archive_path = next_archive_path(out_dir)
    sha_path = Path(f"{archive_path}.sha256")
    fd, tmp_name = tempfile.mkstemp(prefix=f".{archive_path.name}.", suffix=".tmp", dir=str(out_dir))
    tmp_path = Path(tmp_name)
    try:
        os.fchmod(fd, 0o600)
        with os.fdopen(fd, "wb") as raw_fh:
            with tarfile.open(fileobj=raw_fh, mode="w:gz", format=tarfile.PAX_FORMAT) as tf:
                count = write_members(tf)
            raw_fh.flush()
            os.fsync(raw_fh.fileno())
        digest = sha256_file(tmp_path)
        os.replace(tmp_path, archive_path)
        write_file_atomic(sha_path, f"{digest}  {archive_path.name}\n".encode("utf-8"), mode=0o600)
    except Exception:
        try:
            tmp_path.unlink(missing_ok=True)
        except OSError:
            pass
        raise
    prune_old_backups(out_dir, keep)
    print(f"[reze-backup] Created {archive_path} ({count} entries)")
    print(f"[reze-backup] SHA-256: {digest}")


def cmd_backup_dir(source_arg: str, out_arg: str, keep: int) -> None:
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

    finalize_backup(out_dir, write_members, keep)


def cmd_backup_tar(stream_file: str, out_arg: str, keep: int) -> None:
    out_dir = Path(out_arg)
    tar_path = Path(stream_file)

    def write_members(tf_out: tarfile.TarFile) -> int:
        written = 0
        seen: set[str] = set()
        with tarfile.open(tar_path, mode="r:") as tf_in:
            for member in tf_in.getmembers():
                if not (member.isreg() or member.isdir()):
                    print(f"[reze-backup] WARNING: skipping non-file/dir member: {member.name}", file=sys.stderr)
                    continue
                raw = member.name
                while raw.startswith("./"):
                    raw = raw[2:]
                if raw in ("", "."):
                    continue
                rel = validate_member_path(raw, member.isdir())
                if not is_allowed_rel(rel):
                    continue
                if rel in seen:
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

    finalize_backup(out_dir, write_members, keep)


def verify_archive(archive_path: Path) -> list[tuple[str, bool, int]]:
    if not archive_path.exists() or archive_path.is_symlink() or not archive_path.is_file():
        die(f"archive must be an existing regular file: {archive_path}")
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
        with tarfile.open(archive_path, mode="r:gz") as tf:
            for member in tf.getmembers():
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


def cmd_verify(archive_arg: str) -> None:
    archive_path = Path(archive_arg)
    members = verify_archive(archive_path)
    print(f"[reze-backup] Verified {archive_path.name} ({len(members)} safe entries, SHA-256 OK)")


def assert_no_symlink_in_chain(base: Path, rel: str) -> None:
    cur = base
    for part in PurePosixPath(rel).parts:
        cur = cur / part
        if cur.is_symlink():
            die(f"refusing to traverse or overwrite symlink in destination: {cur}")


def cmd_restore(archive_arg: str, dest_arg: str, assume_yes: bool) -> None:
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
    members = verify_archive(archive_path)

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
        with tarfile.open(archive_path, mode="r:gz") as tf:
            for member in tf.getmembers():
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
    except Exception:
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
        cmd_backup_dir(argv[1], argv[2], int(argv[3]))
    elif cmd == "backup-tar":
        cmd_backup_tar(argv[1], argv[2], int(argv[3]))
    elif cmd == "verify":
        cmd_verify(argv[1])
    elif cmd == "restore":
        cmd_restore(argv[1], argv[2], argv[3] == "1")
    else:
        die(f"unknown internal command: {cmd}", 2)


if __name__ == "__main__":
    main(sys.argv[1:])
PY
}

[[ $# -ge 1 ]] || { usage >&2; exit 2; }
SUBCMD="$1"
shift

case "$SUBCMD" in
    backup)
        SOURCE_DIR=""
        VOLUME=""
        OUT_DIR=""
        KEEP=0
        while [[ $# -gt 0 ]]; do
            case "$1" in
                --source)
                    [[ $# -ge 2 ]] || fail "--source requires a value"
                    SOURCE_DIR="$2"
                    shift 2
                    ;;
                --volume)
                    [[ $# -ge 2 ]] || fail "--volume requires a value"
                    VOLUME="$2"
                    shift 2
                    ;;
                --out)
                    [[ $# -ge 2 ]] || fail "--out requires a value"
                    OUT_DIR="$2"
                    shift 2
                    ;;
                --keep)
                    [[ $# -ge 2 ]] || fail "--keep requires a value"
                    [[ "$2" =~ ^[0-9]+$ ]] || fail "--keep must be a positive integer"
                    KEEP="$((10#$2))"
                    (( KEEP >= 1 )) || fail "--keep must be >= 1"
                    shift 2
                    ;;
                --helper-image)
                    [[ $# -ge 2 ]] || fail "--helper-image requires a value"
                    BACKUP_IMAGE="$2"
                    shift 2
                    ;;
                -h|--help)
                    usage
                    exit 0
                    ;;
                *)
                    fail "unknown backup option '$1'"
                    ;;
            esac
        done
        [[ -n "$OUT_DIR" ]] || fail "--out is required"
        if [[ -n "$SOURCE_DIR" && -n "$VOLUME" ]]; then
            fail "--source and --volume cannot be used together"
        fi
        if [[ -z "$SOURCE_DIR" && -z "$VOLUME" ]]; then
            fail "one of --source or --volume is required"
        fi
        command -v python3 >/dev/null 2>&1 || fail "python3 is required"
        if [[ -n "$SOURCE_DIR" ]]; then
            run_py backup-dir "$SOURCE_DIR" "$OUT_DIR" "$KEEP"
        else
            [[ "$VOLUME" =~ ^[a-zA-Z0-9][a-zA-Z0-9_.-]*$ ]] || fail "invalid Docker volume name '$VOLUME'"
            command -v docker >/dev/null 2>&1 || fail "docker is required for --volume"
            docker volume inspect "$VOLUME" >/dev/null 2>&1 || fail "Docker volume not found: $VOLUME"
            mkdir -p "$OUT_DIR"
            TMP_STREAM="$(mktemp "$OUT_DIR/.reze-volume-stream.XXXXXX.tar")"
            docker run --rm --read-only --network none --cap-drop ALL --cap-add DAC_READ_SEARCH --security-opt no-new-privileges \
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
                ' > "$TMP_STREAM"
            run_py backup-tar "$TMP_STREAM" "$OUT_DIR" "$KEEP"
        fi
        ;;
    verify)
        [[ $# -eq 1 ]] || fail "usage: scripts/backup.sh verify <archive.tar.gz>"
        command -v python3 >/dev/null 2>&1 || fail "python3 is required"
        run_py verify "$1"
        ;;
    restore)
        ARCHIVE=""
        DEST_DIR=""
        ASSUME_YES=0
        while [[ $# -gt 0 ]]; do
            case "$1" in
                --dest)
                    [[ $# -ge 2 ]] || fail "--dest requires a value"
                    DEST_DIR="$2"
                    shift 2
                    ;;
                --yes)
                    ASSUME_YES=1
                    shift
                    ;;
                -h|--help)
                    usage
                    exit 0
                    ;;
                -*)
                    fail "unknown restore option '$1'"
                    ;;
                *)
                    if [[ -n "$ARCHIVE" ]]; then
                        fail "unexpected extra argument '$1'"
                    fi
                    ARCHIVE="$1"
                    shift
                    ;;
            esac
        done
        [[ -n "$ARCHIVE" ]] || fail "archive path is required"
        [[ -n "$DEST_DIR" ]] || fail "--dest is required"
        command -v python3 >/dev/null 2>&1 || fail "python3 is required"
        run_py restore "$ARCHIVE" "$DEST_DIR" "$ASSUME_YES"
        ;;
    -h|--help)
        usage
        exit 0
        ;;
    *)
        fail "unknown command '$SUBCMD' (expected backup|verify|restore)"
        ;;
esac
