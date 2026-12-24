#!/usr/bin/env python3
"""Best-effort Cloud Build cache transfers using the worker's service account."""

import argparse
import gzip
import json
import os
from pathlib import Path
import re
import shutil
import stat
import tarfile
import tempfile
from urllib.error import HTTPError
from urllib.parse import quote
from urllib.request import build_opener, HTTPRedirectHandler, ProxyHandler, Request

MAX_BYTES = 300 * 1024 * 1024
METADATA = "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token"


class CacheError(Exception):
    """Only fixed, non-sensitive messages may be logged."""


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def transfer(args, data=None):
    # Never forward credentials through a proxy or a redirect.
    client = build_opener(ProxyHandler({}), NoRedirect())
    metadata = os.environ.get("REZE_GCS_METADATA_URL", METADATA)
    with client.open(Request(metadata, headers={"Metadata-Flavor": "Google"}), timeout=3) as response:
        token = json.loads(response.read(65536))["access_token"]
    if not isinstance(token, str) or not token or not token.isprintable():
        raise CacheError("invalid metadata response")
    base = os.environ.get("REZE_GCS_API_BASE", "https://storage.googleapis.com").rstrip("/")
    path = f"/storage/v1/b/{quote(args.bucket, safe='')}/o"
    name = quote(args.object, safe="")
    headers = {"Authorization": f"Bearer {token}"}
    if data is None:
        url = f"{base}{path}/{name}?alt=media"
    else:
        url = f"{base}/upload{path}?uploadType=media&name={name}"
        headers.update({"Content-Type": "application/gzip", "Content-Length": str(data.tell())})
        data.seek(0)
    return client.open(Request(url, data=data, headers=headers), timeout=30)


class LimitedWriter:
    def __init__(self, file):
        self.file = file

    def write(self, block):
        if self.file.tell() + len(block) > MAX_BYTES:
            raise CacheError("size limit exceeded")
        return self.file.write(block)


def unpack(data, stage, target):
    # Bound expanded tar headers and payload too, and verify gzip CRC before publishing.
    with tempfile.TemporaryFile() as raw:
        with gzip.GzipFile(fileobj=data, mode="rb") as stream:
            shutil.copyfileobj(stream, LimitedWriter(raw))
        raw.seek(0)
        with tarfile.open(fileobj=raw, mode="r:") as archive:
            for member in archive:
                path = Path(member.name)
                if (not member.name or path.is_absolute() or ".." in path.parts
                        or not (member.isfile() or member.isdir())
                        or member.sparse is not None or member.size < 0
                        or member.size > MAX_BYTES):
                    raise CacheError("unsafe archive")
                dest = stage / path
                if member.isdir():
                    dest.mkdir(parents=True, exist_ok=True)
                else:
                    dest.parent.mkdir(parents=True, exist_ok=True)
                    with archive.extractfile(member) as source, dest.open("xb") as out:
                        shutil.copyfileobj(source, out)
                    if member.mode & 0o100:
                        dest.chmod(0o700)
            # tarfile can treat a damaged next header as EOF.
            raw.seek(archive.offset)
            padding = iter(lambda: raw.read(65536), b"")
            if raw.read(1024) != bytes(1024) or any(block.strip(b"\0") for block in padding):
                raise CacheError("corrupt archive")
    # Check all destination paths, including implicit parents, before moving any file.
    for entry in stage.rglob("*"):
        dest = target / entry.relative_to(stage)
        if dest.is_symlink() or (dest.exists() and dest.is_dir() != entry.is_dir()):
            raise CacheError("unsafe destination")
    fd = os.open(target, os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        publish(stage, fd)
    finally:
        os.close(fd)


def publish(stage, target):
    # Walk existing directories using pinned descriptors, never through links.
    with os.scandir(stage) as entries:
        for entry in entries:
            if entry.is_dir(follow_symlinks=False):
                try:
                    os.mkdir(entry.name, dir_fd=target)
                except FileExistsError:
                    pass
                child = os.open(entry.name, os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=target)
                try:
                    publish(entry.path, child)
                finally:
                    os.close(child)
            else:
                os.replace(entry.path, entry.name, dst_dir_fd=target)


def restore(args, data):
    args.dir.mkdir(parents=True, exist_ok=True)
    with transfer(args) as response:
        length = response.headers.get("Content-Length")
        if length and int(length) > MAX_BYTES:
            raise CacheError("size limit exceeded")
        shutil.copyfileobj(response, LimitedWriter(data))
        if length and data.tell() != int(length):
            raise CacheError("incomplete download")
    data.seek(0)
    with tempfile.TemporaryDirectory(dir=args.dir.parent) as stage:
        unpack(data, Path(stage), args.dir)


def pack(root, data):
    total = 0
    with tarfile.open(fileobj=LimitedWriter(data), mode="w:gz", dereference=False, compresslevel=1) as archive:
        for directory, _, files, fd in os.fwalk(root):
            relative = Path(directory).relative_to(root)
            if relative.parts:
                info = tarfile.TarInfo(str(relative))
                info.type = tarfile.DIRTYPE
                info.mode = 0o755
                archive.addfile(info)
            for name in files:
                if not stat.S_ISREG(os.stat(name, dir_fd=fd, follow_symlinks=False).st_mode):
                    continue
                flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
                with os.fdopen(os.open(name, flags, dir_fd=fd), "rb") as source:
                    st = os.fstat(source.fileno())
                    if not stat.S_ISREG(st.st_mode):
                        continue
                    total += st.st_size
                    if total > MAX_BYTES:
                        raise CacheError("size limit exceeded")
                    info = tarfile.TarInfo(str(relative / name))
                    info.size = st.st_size
                    info.mode = st.st_mode & 0o777
                    archive.addfile(info, source)
        # Include the two end markers and final tar record padding.
        record = tarfile.RECORDSIZE
        if (archive.offset + 1024 + record - 1) // record * record > MAX_BYTES:
            raise CacheError("size limit exceeded")
        return bool(archive.offset)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("save", "restore"))
    parser.add_argument("--bucket", required=True)
    parser.add_argument("--object", required=True)
    parser.add_argument("--dir", required=True)
    args = parser.parse_args()
    try:
        root = Path(args.dir)
        if (not re.fullmatch(r"[a-z0-9._-]+", args.bucket) or args.bucket in (".", "..")
                or not re.fullmatch(r"[A-Za-z0-9._-]+(?:/[A-Za-z0-9._-]+)*", args.object)
                or ".." in args.object or "." in args.object.split("/")
                or not root.name or ".." in root.parts or "\0" in args.dir
                or root.absolute() != root.resolve() or (root.exists() and not root.is_dir())):
            raise CacheError("invalid arguments")
        args.dir = root
        with tempfile.TemporaryFile() as data:
            if args.action == "restore":
                restore(args, data)
            elif not root.exists() or not pack(root, data):
                print("[gcs-cache] skip save (empty dir)")
                return
            else:
                with transfer(args, data):
                    pass
        print(f"[gcs-cache] {args.action} complete")
    except CacheError as error:
        print(f"[gcs-cache] skip {args.action} ({error})")
    except HTTPError as error:
        error.close()
        print(f"[gcs-cache] skip {args.action} (HTTP {error.code})")
    except Exception:
        # Even exception text from the HTTP stack may contain credentials.
        print(f"[gcs-cache] skip {args.action} (cache unavailable or corrupt)")


if __name__ == "__main__":
    main()
