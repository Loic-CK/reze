#!/usr/bin/env python3
"""ReZE full-stack engine, custom asset, and cstrike config installer.

Pure Python 3 stdlib helper invoked by scripts/install.sh (and unit tests).
"""

from __future__ import annotations

import argparse
import glob
import hashlib
import io
import json
import os
import platform
import re
import secrets
import shutil
import socket
import stat
import struct
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.error
import urllib.request
import zipfile
from typing import Callable, Iterable


USER_AGENT = "reze-installer/1.3.0"
DEFAULT_GITLAB_PROJECT_ID = "89494150"
DEFAULT_ASSETS_VERSION = "1.0.0"
DEFAULT_ASSETS_URL = (
    f"https://gitlab.com/api/v4/projects/{DEFAULT_GITLAB_PROJECT_ID}"
    f"/packages/generic/reze-assets/{DEFAULT_ASSETS_VERSION}"
    f"/reze-assets-{DEFAULT_ASSETS_VERSION}.tar.gz"
)
DEFAULT_ASSETS_PACKAGE_BASE = (
    f"https://gitlab.com/api/v4/projects/{DEFAULT_GITLAB_PROJECT_ID}"
    f"/packages/generic/reze-assets/{DEFAULT_ASSETS_VERSION}"
)

STACK_ARTIFACTS = {
    "rehlds": {
        "version": "3.15.0.896",
        "filename": "rehlds-bin-3.15.0.896.zip",
        "url": "https://github.com/rehlds/ReHLDS/releases/download/3.15.0.896/rehlds-bin-3.15.0.896.zip",
        "sha256": "997baeb7ef3842dab3e034d82dc651ebfe560c23b158adce660a6b97976b4e2b",
    },
    "regamedll": {
        "version": "5.30.0.814",
        "filename": "regamedll-bin-5.30.0.814.zip",
        "url": "https://github.com/rehlds/ReGameDLL_CS/releases/download/5.30.0.814/regamedll-bin-5.30.0.814.zip",
        "sha256": "457f5c96a4d10280fcad47f106cbd5be86363a47df1ccab91c514e9d1bc6fd18",
    },
    "metamod": {
        "version": "1.3.0.149",
        "filename": "metamod-bin-1.3.0.149.zip",
        "url": "https://github.com/rehlds/Metamod-R/releases/download/1.3.0.149/metamod-bin-1.3.0.149.zip",
        "sha256": "ede7f59c4e0220afe8c02aa348a130cce527f87d36ffdb674e37a501ce57be94",
    },
    "yapb": {
        "version": "4.4.957",
        "filename": "yapb-4.4.957-linux.tar.xz",
        "url": "https://github.com/yapb/yapb/releases/download/4.4.957/yapb-4.4.957-linux.tar.xz",
        "sha256": "8c095ac89b9b2ccc70a66a71d608e1a570b5268c57c6083ced8c06161533a4b1",
    },
    "reapi": {
        "version": "5.29.0.358",
        "filename": "reapi-bin-5.29.0.358.zip",
        "url": "https://github.com/rehlds/ReAPI/releases/download/5.29.0.358/reapi-bin-5.29.0.358.zip",
        "sha256": "f33a7435540bea8706db3fa948e51a85b511f5b18c383b97402a204dc5419195",
    },
    "amxx_base": {
        "version": "1.10.0-git5488",
        "filename": "amxmodx-1.10.0-git5488-base-linux.tar.gz",
        "url": "https://www.amxmodx.org/amxxdrop/1.10/amxmodx-1.10.0-git5488-base-linux.tar.gz",
        "sha256": "b537f5c5972294afcd5b022e5ffc44627738dfb029ad1b2eab5dc482c8812391",
    },
    "amxx_cstrike": {
        "version": "1.10.0-git5488",
        "filename": "amxmodx-1.10.0-git5488-cstrike-linux.tar.gz",
        "url": "https://www.amxmodx.org/amxxdrop/1.10/amxmodx-1.10.0-git5488-cstrike-linux.tar.gz",
        "sha256": "8a8078da42220587c264c3bde03a76218edd70fcb62b52647256f5b5047c95ec",
    },
}

JP4_GRAPH_ARTIFACT = {
    "filename": "ze_jurassicpark4.graph",
    "url": "https://raw.githubusercontent.com/yapb/graph/master/graph/ze_jurassicpark4.graph",
    "sha256": "c6cc16c9e062fe286faf52b7289b7f65f913f31a96494597f49c81047cca17df",
}

UPSTREAM_ASSET_ARCHIVES = {
    "jp4": {
        "filename": "110_ze_jurassicpark4.rar",
        "url": "https://gamebanana.com/dl/292479",
        "sha256": "98cbce0f76d9e520fc9607d1bcf1efa052c09709a22e0f2c947a2a3314446ce3",
    },
    "reze_zm_classic": {
        "filename": "hl_zm_for_cs.rar",
        "url": "https://gamebanana.com/dl/980056",
        "sha256": "cc9022f26e5e10ada4362f135ee0f47893b073e91143835203012d66071df5f7",
        "player_model": "reze_zm_classic",
    },
    "reze_zm_fast": {
        "filename": "zombified_leet.rar",
        "url": "https://gamebanana.com/dl/716687",
        "sha256": "e1961ae5968ab012502974385480e16fe6cc57ddb30faa5ba44e6eecdf81fe36",
        "player_model": "reze_zm_fast",
    },
    "reze_zm_tank": {
        "filename": "zombie_arctic.rar",
        "url": "https://gamebanana.com/dl/932600",
        "sha256": "8d7f7d905d471dee0edad180d1dcd53d0449648da1d6b1b8814edf562f5ede63",
        "player_model": "reze_zm_tank",
    },
    "reze_zm_mother": {
        "filename": "zombified_terror.rar",
        "url": "https://gamebanana.com/dl/699961",
        "sha256": "8f4c94ca3028753bbbbc633733100635984fb7298e91dc71c6084c6ccef422d1",
        "player_model": "reze_zm_mother",
    },
    "reze_zm_nemesis": {
        "filename": "nemesis_2.rar",
        "url": "https://gamebanana.com/dl/238149",
        "sha256": "51a3c5af2103ef4aef61e69c79823f263fcb5b95bc6f0f075efcf7f1fcc22417",
        "player_model": "reze_zm_nemesis",
    },
    "v_claw": {
        "filename": "v_zombiehands_uvazquez.rar",
        "url": "https://gamebanana.com/dl/245107",
        "sha256": "94c1ceccc1298c0590b4229853f0774e46ca9f9ec76df995ba2dab01ee268add",
    },
}

REQUIRED_ZOMBIE_MODELS = [
    "reze_zm_classic",
    "reze_zm_fast",
    "reze_zm_tank",
    "reze_zm_mother",
    "reze_zm_nemesis",
]
REQUIRED_CLAW_MODELS = [
    "models/reze/v_claw_classic.mdl",
    "models/reze/v_claw_fast.mdl",
    "models/reze/v_claw_mother.mdl",
]
STOCK_WADS = {
    "cstrike.wad",
    "halflife.wad",
    "liquids.wad",
    "decals.wad",
    "cached.wad",
    "fonts.wad",
    "spraypaint.wad",
    "tempdecal.wad",
    "xeno.wad",
}
STEAMID_RE = re.compile(r"^(STEAM|VALVE)_[0-5]:[01]:[0-9]+$")
STEAMCMD_CDNS = {
    "linux": "https://steamcdn-a.akamaihd.net/client",
    "steamrt64": "https://client-update.steamstatic.com",
}


def log(msg: str) -> None:
    print(f"[install] {msg}", flush=True)


def warn(msg: str) -> None:
    print(f"[install] WARN: {msg}", file=sys.stderr, flush=True)


def sha256_file(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        while True:
            chunk = fh.read(65536)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def strip_dot_slash(path: str) -> str:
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
    """Return True if path is a valid GoldSrc StudioMDL v10 binary."""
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
    """Return True if path is a valid GoldSrc BSP v30 file."""
    if not os.path.isfile(path) or os.path.getsize(path) < 1024:
        return False
    with open(path, "rb") as fh:
        hdr = fh.read(4)
    if len(hdr) < 4:
        return False
    return struct.unpack_from("<I", hdr, 0)[0] == 30


def download_file(
    url: str,
    dest_path: str,
    expected_sha256: str = "",
    retries: int = 3,
    timeout: int = 45,
) -> bool:
    """Download url to dest_path with cache & SHA-256 check. Returns False on 404."""
    os.makedirs(os.path.dirname(os.path.abspath(dest_path)), exist_ok=True)
    if os.path.isfile(dest_path) and os.path.getsize(dest_path) > 0:
        if not expected_sha256 or sha256_file(dest_path) == expected_sha256:
            return True
        os.remove(dest_path)

    last_err: Exception | None = None
    for attempt in range(1, retries + 1):
        tmp_fd, tmp_path = tempfile.mkstemp(
            dir=os.path.dirname(os.path.abspath(dest_path)),
            prefix=".dl-",
            suffix=".tmp",
        )
        os.close(tmp_fd)
        try:
            req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
            with urllib.request.urlopen(req, timeout=timeout) as resp, open(tmp_path, "wb") as out:
                shutil.copyfileobj(resp, out, 65536)
            if os.path.getsize(tmp_path) == 0:
                raise RuntimeError(f"Downloaded empty file from {url}")
            if expected_sha256:
                got = sha256_file(tmp_path)
                if got != expected_sha256:
                    raise RuntimeError(
                        f"SHA-256 mismatch for {url}: expected {expected_sha256}, got {got}"
                    )
            os.replace(tmp_path, dest_path)
            return True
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


def safe_extract_zip(
    archive_path: str,
    dest_dir: str,
    prefix: str = "",
    skip_fn: Callable[[str], bool] | None = None,
) -> list[str]:
    """Safely extract zip members matching prefix into dest_dir."""
    extracted: list[str] = []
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
            target = ensure_safe_child(dest_dir, rel)
            os.makedirs(os.path.dirname(target), exist_ok=True)
            with zf.open(info, "r") as src, open(target, "wb") as dst:
                shutil.copyfileobj(src, dst)
            mode = (info.external_attr >> 16) & 0o777
            if mode & 0o111:
                os.chmod(target, mode | 0o755)
            extracted.append(rel)
    return extracted


def safe_extract_tar(
    archive_path: str,
    dest_dir: str,
    prefix: str = "",
    skip_fn: Callable[[str], bool] | None = None,
) -> list[str]:
    """Safely extract tar (.tar.gz / .tar.xz) regular files into dest_dir."""
    extracted: list[str] = []
    with tarfile.open(archive_path, "r:*") as tf:
        for member in tf.getmembers():
            raw_name = strip_dot_slash(member.name)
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
            target = ensure_safe_child(dest_dir, rel)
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
    if os.path.isfile(path):
        st = os.stat(path)
        os.chmod(path, st.st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)


def parse_steamcmd_manifest(text: str, channel: str = "linux") -> list[dict[str, str]]:
    """Read only the known Linux SteamCMD packages from Valve's HTTPS manifest."""
    if channel not in STEAMCMD_CDNS:
        raise ValueError(f"Unsupported SteamCMD channel: {channel}")
    packages = []
    names = ("steamcmd_public_all", f"steamcmd_bins_{channel}",
             f"steamcmd_siteserverui_{channel}", f"steamcmd_{channel}")
    for package in names:
        blocks = re.findall(rf'"{package}"\s*\{{([^{{}}]*)\}}', text)
        if len(blocks) != 1:
            raise ValueError(f"SteamCMD manifest missing or duplicating {package}")
        fields = dict(re.findall(r'"([^"]+)"\s*"([^"]*)"', blocks[0]))
        filename, digest = fields.get("file", ""), fields.get("sha2", "")
        if not re.fullmatch(rf"{package}\.zip\.[0-9a-f]{{40}}", filename):
            raise ValueError(f"Unsafe SteamCMD package filename: {filename!r}")
        if not re.fullmatch(r"[0-9a-f]{64}", digest):
            raise ValueError(f"Missing SHA-256 for SteamCMD package {package}")
        packages.append({"filename": filename, "sha256": digest})
    return packages


def cmd_install_steamcmd(args: argparse.Namespace) -> int:
    """Repair the obsolete 2017 bootstrapper using only Valve's HTTPS packages."""
    steamcmd_dir = os.path.abspath(args.steamcmd_dir)
    cache_dir = os.path.abspath(args.cache_dir)
    os.makedirs(steamcmd_dir, exist_ok=True)
    os.makedirs(cache_dir, exist_ok=True)
    channel = "steamrt64" if platform.machine() == "x86_64" else "linux"
    cdn = STEAMCMD_CDNS[channel]
    binary_dir = "linux64" if channel == "steamrt64" else "linux32"
    req = urllib.request.Request(f"{cdn}/steam_cmd_{channel}",
                                 headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=45) as response:
        manifest = response.read(256 * 1024).decode("utf-8")
    packages = parse_steamcmd_manifest(manifest, channel)
    with tempfile.TemporaryDirectory(prefix="steamcmd-", dir=cache_dir) as stage:
        for package in packages:
            archive = os.path.join(cache_dir, package["filename"])
            log(f"Downloading official SteamCMD package {package['filename']}...")
            if not download_file(f"{cdn}/{package['filename']}", archive, package["sha256"]):
                raise RuntimeError(f"Official SteamCMD package unavailable: {package['filename']}")
            safe_extract_zip(archive, stage)
        for required in ("steamcmd.sh", f"{binary_dir}/steamcmd", f"{binary_dir}/steamclient.so"):
            if not os.path.isfile(os.path.join(stage, required)):
                raise RuntimeError(f"Official SteamCMD packages are missing {required}")
        for root, _, files in os.walk(stage):
            for name in files:
                source = os.path.join(root, name)
                target = ensure_safe_child(steamcmd_dir, os.path.relpath(source, stage))
                os.makedirs(os.path.dirname(target), exist_ok=True)
                if os.path.isfile(target):
                    os.chmod(target, os.stat(target).st_mode | stat.S_IWUSR)
                shutil.copy2(source, target)
    ensure_executable(os.path.join(steamcmd_dir, "steamcmd.sh"))
    ensure_executable(os.path.join(steamcmd_dir, binary_dir, "steamcmd"))
    package_dir = os.path.join(steamcmd_dir, "package")
    os.makedirs(package_dir, exist_ok=True)
    with open(os.path.join(package_dir, f"steam_cmd_{channel}.installed"), "w", encoding="utf-8") as fh:
        fh.write(manifest)
    log("Repaired SteamCMD from Valve's HTTPS CDN with manifest SHA-256 verification.")
    return 0


def patch_yapb_cfg(cfg_path: str) -> None:
    """Keep fresh YaPB idle on boot so ReZE native bots or manual yb add control population."""
    if not os.path.isfile(cfg_path):
        return
    with open(cfg_path, "r", encoding="utf-8", errors="replace") as fh:
        text = fh.read()
    text = re.sub(r'(?m)^yb_quota\s+"[^"]*"', 'yb_quota "0"', text)
    text = re.sub(r'(?m)^yb_join_after_player\s+"[^"]*"', 'yb_join_after_player "0"', text)
    with open(cfg_path, "w", encoding="utf-8") as fh:
        fh.write(text)


def ensure_amxx_module_enabled(modules_ini: str, module_name: str) -> None:
    """Uncomment or append a module entry in addons/amxmodx/configs/modules.ini."""
    if not os.path.isfile(modules_ini):
        return
    with open(modules_ini, "r", encoding="utf-8", errors="replace") as fh:
        lines = fh.read().splitlines()
    found_active = False
    new_lines: list[str] = []
    pat = re.compile(rf"^\s*;?\s*{re.escape(module_name)}\s*$")
    for line in lines:
        if pat.match(line):
            if not found_active:
                new_lines.append(module_name)
                found_active = True
            continue
        new_lines.append(line)
    if not found_active:
        new_lines.append(module_name)
    with open(modules_ini, "w", encoding="utf-8") as fh:
        fh.write("\n".join(new_lines) + "\n")


def cmd_install_stack(args: argparse.Namespace) -> int:
    hlds_dir = os.path.abspath(args.hlds_dir)
    cstrike_dir = os.path.join(hlds_dir, "cstrike")
    cache_dir = os.path.abspath(args.cache_dir)
    os.makedirs(cstrike_dir, exist_ok=True)
    os.makedirs(cache_dir, exist_ok=True)

    # 1. ReHLDS
    rehlds_info = STACK_ARTIFACTS["rehlds"]
    rehlds_zip = os.path.join(cache_dir, rehlds_info["filename"])
    log(f"Installing ReHLDS {rehlds_info['version']}...")
    download_file(rehlds_info["url"], rehlds_zip, rehlds_info["sha256"])
    safe_extract_zip(rehlds_zip, hlds_dir, prefix="bin/linux32/")
    for exe in ("hlds_linux", "hltv", "hlds_run"):
        ensure_executable(os.path.join(hlds_dir, exe))

    # 2. ReGameDLL_CS
    regame_info = STACK_ARTIFACTS["regamedll"]
    regame_zip = os.path.join(cache_dir, regame_info["filename"])
    log(f"Installing ReGameDLL_CS {regame_info['version']}...")
    download_file(regame_info["url"], regame_zip, regame_info["sha256"])
    safe_extract_zip(regame_zip, cstrike_dir, prefix="bin/linux32/cstrike/")

    # 3. Metamod-R
    meta_info = STACK_ARTIFACTS["metamod"]
    meta_zip = os.path.join(cache_dir, meta_info["filename"])
    log(f"Installing Metamod-R {meta_info['version']}...")
    download_file(meta_info["url"], meta_zip, meta_info["sha256"])
    meta_cfg_exists = os.path.isfile(os.path.join(cstrike_dir, "addons/metamod/config.ini"))

    def skip_meta(rel: str) -> bool:
        if not rel.startswith("addons/metamod/") or rel.endswith(".dll"):
            return True
        if rel == "addons/metamod/config.ini" and meta_cfg_exists and not args.force_configs:
            return True
        return False

    safe_extract_zip(meta_zip, cstrike_dir, skip_fn=skip_meta)

    # 4. Optional YaPB; native bots do not depend on this plugin or its graphs.
    if args.with_yapb:
        yapb_info = STACK_ARTIFACTS["yapb"]
        yapb_txz = os.path.join(cache_dir, yapb_info["filename"])
        log(f"Installing YaPB {yapb_info['version']}...")
        download_file(yapb_info["url"], yapb_txz, yapb_info["sha256"])
        yapb_cfg_path = os.path.join(cstrike_dir, "addons/yapb/conf/yapb.cfg")
        yapb_cfg_exists = os.path.isfile(yapb_cfg_path)

        def skip_yapb(rel: str) -> bool:
            return rel == "addons/yapb/conf/yapb.cfg" and yapb_cfg_exists and not args.force_configs

        safe_extract_tar(yapb_txz, cstrike_dir, skip_fn=skip_yapb)
        if not yapb_cfg_exists or args.force_configs:
            patch_yapb_cfg(yapb_cfg_path)

    # 5. Optional AMX Mod X + ReAPI
    if not args.no_amxx:
        amxx_dir = os.path.join(cstrike_dir, "addons/amxmodx")
        preserved_files = {}
        for rel_cfg in ("configs/users.ini", "configs/plugins.ini", "configs/modules.ini", "configs/amxx.cfg"):
            full = os.path.join(amxx_dir, rel_cfg)
            if os.path.isfile(full) and not args.force_configs:
                with open(full, "rb") as fh:
                    preserved_files[full] = fh.read()

        for key in ("amxx_base", "amxx_cstrike"):
            info = STACK_ARTIFACTS[key]
            arc = os.path.join(cache_dir, info["filename"])
            log(f"Installing AMX Mod X ({key}) {info['version']}...")
            download_file(info["url"], arc, info["sha256"])
            safe_extract_tar(arc, cstrike_dir)

        reapi_info = STACK_ARTIFACTS["reapi"]
        reapi_zip = os.path.join(cache_dir, reapi_info["filename"])
        log(f"Installing ReAPI {reapi_info['version']}...")
        download_file(reapi_info["url"], reapi_zip, reapi_info["sha256"])
        safe_extract_zip(
            reapi_zip,
            cstrike_dir,
            skip_fn=lambda rel: not rel.startswith("addons/amxmodx/") or rel.endswith(".dll"),
        )

        for full, content in preserved_files.items():
            os.makedirs(os.path.dirname(full), exist_ok=True)
            with open(full, "wb") as fh:
                fh.write(content)
        ensure_amxx_module_enabled(os.path.join(amxx_dir, "configs/modules.ini"), "reapi")

    return 0


def find_rar_extractor() -> tuple[str, list[str]] | None:
    """Prefer libarchive: unar cannot decode some checksum-verified model archives."""
    if shutil.which("bsdtar"):
        return ("bsdtar", ["bsdtar", "-xf"])
    if shutil.which("unrar"):
        return ("unrar", ["unrar", "x", "-o+"])
    if shutil.which("unar"):
        return ("unar", ["unar", "-force-overwrite", "-no-directory", "-o"])
    return None


def extract_rar_archive(extractor: tuple[str, list[str]], archive_path: str, out_dir: str) -> None:
    os.makedirs(out_dir, exist_ok=True)
    kind, _ = extractor
    if kind == "unar":
        cmd = ["unar", "-q", "-force-overwrite", "-o", out_dir, archive_path]
    elif kind == "bsdtar":
        cmd = ["bsdtar", "-xf", archive_path, "-C", out_dir]
    else:
        cmd = ["unrar", "x", "-y", "-o+", archive_path, out_dir + os.sep]
    res = subprocess.run(cmd, capture_output=True, text=True, check=False)
    if res.returncode != 0:
        hint = (
            " Install bsdtar (Debian/Ubuntu/WSL: sudo apt-get install libarchive-tools) "
            "and rerun the installer; unar cannot decode some valid RAR archives."
            if kind == "unar" else ""
        )
        raise RuntimeError(
            f"{kind} failed extracting {os.path.basename(archive_path)} (rc={res.returncode}): "
            f"{res.stderr.strip()}{hint}"
        )


def assets_already_installed(cstrike_dir: str, with_yapb: bool = False) -> bool:
    bsp = os.path.join(cstrike_dir, "maps/ze_jurassicpark4.bsp")
    graph = os.path.join(cstrike_dir, "addons/yapb/data/graph/ze_jurassicpark4.graph")
    if not validate_goldsrc_bsp(bsp):
        return False
    if with_yapb and (not os.path.isfile(graph) or os.path.getsize(graph) == 0):
        return False
    for model_name in REQUIRED_ZOMBIE_MODELS:
        mdl = os.path.join(cstrike_dir, f"models/player/{model_name}/{model_name}.mdl")
        if not validate_goldsrc_mdl(mdl):
            return False
    for rel_claw in REQUIRED_CLAW_MODELS:
        if not validate_goldsrc_mdl(os.path.join(cstrike_dir, rel_claw)):
            return False
    return True


def install_assets_from_tarball(archive_path: str, cstrike_dir: str, with_yapb: bool = False) -> None:
    log(f"Extracting custom assets bundle {os.path.basename(archive_path)}...")
    safe_extract_tar(
        archive_path,
        cstrike_dir,
        skip_fn=lambda rel: (
            rel.lower().endswith(".ztmp")
            or os.path.basename(rel).lower() == "thumbs.db"
            or (not with_yapb and rel.startswith("addons/yapb/"))
        ),
    )


def choose_primary_mdl(candidates: list[str]) -> str:
    """Pick primary player/weapon MDL, skipping split *T.mdl texture companions."""
    non_t = [p for p in candidates if not os.path.basename(p).lower().endswith("t.mdl")]
    pool = non_t if non_t else candidates
    pool.sort(key=lambda p: (0 if "models/" in p.replace("\\", "/") else 1, len(p), p))
    return pool[0]


def install_player_model_from_rar(
    extractor: tuple[str, list[str]],
    archive_path: str,
    cstrike_dir: str,
    target_name: str,
) -> None:
    with tempfile.TemporaryDirectory(prefix=f"reze-{target_name}-") as tmp:
        extract_rar_archive(extractor, archive_path, tmp)
        mdls = sorted(glob.glob(os.path.join(tmp, "**", "*.mdl"), recursive=True))
        valid_mdls = [m for m in mdls if validate_goldsrc_mdl(m)]
        if not valid_mdls:
            raise RuntimeError(f"No valid GoldSrc .mdl found in {os.path.basename(archive_path)}")
        main_src = choose_primary_mdl(valid_mdls)
        dest_dir = os.path.join(cstrike_dir, "models/player", target_name)
        os.makedirs(dest_dir, exist_ok=True)
        dest_main = os.path.join(dest_dir, f"{target_name}.mdl")
        shutil.copy2(main_src, dest_main)
        patch_mdl_header_name(dest_main, f"{target_name}.mdl")

        # Handle GoldSrc split texture companions (<stem>T.mdl / <stem>t.mdl)
        stem = os.path.splitext(os.path.basename(main_src))[0].lower()
        src_dir = os.path.dirname(main_src)
        for entry in os.listdir(src_dir):
            if entry.lower() in (f"{stem}t.mdl",):
                comp_src = os.path.join(src_dir, entry)
                if validate_goldsrc_mdl(comp_src):
                    dest_comp = os.path.join(dest_dir, f"{target_name}T.mdl")
                    shutil.copy2(comp_src, dest_comp)
                    patch_mdl_header_name(dest_comp, f"{target_name}T.mdl")
                break


def install_claws_from_rar(
    extractor: tuple[str, list[str]],
    archive_path: str,
    cstrike_dir: str,
) -> None:
    with tempfile.TemporaryDirectory(prefix="reze-claw-") as tmp:
        extract_rar_archive(extractor, archive_path, tmp)
        mdls = sorted(glob.glob(os.path.join(tmp, "**", "*.mdl"), recursive=True))
        valid_mdls = [m for m in mdls if validate_goldsrc_mdl(m)]
        if not valid_mdls:
            raise RuntimeError(f"No valid GoldSrc viewmodel .mdl found in {os.path.basename(archive_path)}")
        main_src = choose_primary_mdl(valid_mdls)
        out_dir = os.path.join(cstrike_dir, "models/reze")
        os.makedirs(out_dir, exist_ok=True)
        for rel_claw in REQUIRED_CLAW_MODELS:
            dest_claw = os.path.join(cstrike_dir, rel_claw)
            shutil.copy2(main_src, dest_claw)
            patch_mdl_header_name(dest_claw, rel_claw)


def install_jp4_from_rar(
    extractor: tuple[str, list[str]],
    archive_path: str,
    cstrike_dir: str,
) -> None:
    with tempfile.TemporaryDirectory(prefix="reze-jp4-") as tmp:
        extract_rar_archive(extractor, archive_path, tmp)
        src_root = os.path.join(tmp, "cstrike")
        if not os.path.isdir(src_root):
            src_root = tmp
        for root, _, files in os.walk(src_root):
            for fname in files:
                lower = fname.lower()
                if lower == "thumbs.db" or lower.endswith(".ztmp"):
                    continue
                src_file = os.path.join(root, fname)
                rel = os.path.relpath(src_file, src_root)
                if lower.endswith(".mdl") and not validate_goldsrc_mdl(src_file):
                    raise RuntimeError(f"Corrupt MDL extracted from ze_jurassicpark4 archive: {rel}")
                if lower.endswith(".bsp") and not validate_goldsrc_bsp(src_file):
                    raise RuntimeError(f"Corrupt BSP extracted from ze_jurassicpark4 archive: {rel}")
                dest_file = ensure_safe_child(cstrike_dir, rel)
                os.makedirs(os.path.dirname(dest_file), exist_ok=True)
                shutil.copy2(src_file, dest_file)


def validate_installed_assets(cstrike_dir: str) -> None:
    bsp = os.path.join(cstrike_dir, "maps/ze_jurassicpark4.bsp")
    if not validate_goldsrc_bsp(bsp):
        raise RuntimeError(f"Invalid or missing ze_jurassicpark4.bsp at {bsp}")
    for model_name in REQUIRED_ZOMBIE_MODELS:
        mdl = os.path.join(cstrike_dir, f"models/player/{model_name}/{model_name}.mdl")
        if not validate_goldsrc_mdl(mdl):
            raise RuntimeError(f"Invalid or missing player model: {mdl}")
    for rel_claw in REQUIRED_CLAW_MODELS:
        claw = os.path.join(cstrike_dir, rel_claw)
        if not validate_goldsrc_mdl(claw):
            raise RuntimeError(f"Invalid or missing claw viewmodel: {claw}")


def cmd_install_assets(args: argparse.Namespace) -> int:
    cstrike_dir = os.path.abspath(args.cstrike_dir)
    cache_dir = os.path.abspath(args.cache_dir)
    os.makedirs(cstrike_dir, exist_ok=True)
    os.makedirs(cache_dir, exist_ok=True)

    def ensure_optional_graph() -> None:
        if not args.with_yapb:
            return
        graph_dest = os.path.join(cstrike_dir, "addons/yapb/data/graph/ze_jurassicpark4.graph")
        if args.force or not os.path.isfile(graph_dest) or os.path.getsize(graph_dest) == 0:
            log("Downloading optional YaPB graph for ze_jurassicpark4...")
            if not download_file(JP4_GRAPH_ARTIFACT["url"], graph_dest, JP4_GRAPH_ARTIFACT["sha256"]):
                raise RuntimeError("Optional YaPB graph download returned HTTP 404")

    if not args.force and assets_already_installed(cstrike_dir):
        ensure_optional_graph()
        log("Custom zombie models, claw viewmodels, and ze_jurassicpark4 already present and valid.")
        return 0

    # Tier 1: Explicit local assets archive
    if args.assets_archive:
        arc = os.path.abspath(args.assets_archive)
        if not os.path.isfile(arc):
            raise RuntimeError(f"Assets archive not found: {arc}")
        install_assets_from_tarball(arc, cstrike_dir, args.with_yapb)
        validate_installed_assets(cstrike_dir)
        ensure_optional_graph()
        log("Installed custom assets from local archive.")
        return 0

    # Tier 2: GitLab Generic Package Registry bundle
    assets_url = os.environ.get("REZE_ASSETS_URL", DEFAULT_ASSETS_URL).strip()
    assets_sha = os.environ.get("REZE_ASSETS_SHA256", "").strip()
    if assets_url:
        bundle_cache = os.path.join(cache_dir, os.path.basename(assets_url) or "reze-assets.tar.gz")
        try:
            if download_file(assets_url, bundle_cache, expected_sha256=assets_sha, retries=2, timeout=30):
                install_assets_from_tarball(bundle_cache, cstrike_dir, args.with_yapb)
                validate_installed_assets(cstrike_dir)
                ensure_optional_graph()
                log("Installed custom assets from ReZE package bundle.")
                return 0
            log("Pre-packed ReZE assets bundle not published yet (HTTP 404); falling back to upstream mirrors.")
        except Exception as exc:  # noqa: BLE001
            warn(f"Assets bundle unavailable ({exc}); falling back to upstream mirrors.")

    # Tier 3: Upstream public mirrors
    ensure_optional_graph()

    extractor = find_rar_extractor()
    if extractor is None:
        warn(
            "No RAR extractor (unar, bsdtar, or unrar) installed; skipping GameBanana map/model downloads. "
            "Install 'libarchive-tools' (bsdtar) or pass --assets-archive <bundle.tar.gz>. "
            "Server will still start using stock CS models / de_dust2 fallback."
        )
        return 0

    log(f"Downloading custom zombie models & ze_jurassicpark4 (extractor={extractor[0]})...")
    jp4_arc = os.path.join(cache_dir, UPSTREAM_ASSET_ARCHIVES["jp4"]["filename"])
    download_file(
        UPSTREAM_ASSET_ARCHIVES["jp4"]["url"],
        jp4_arc,
        UPSTREAM_ASSET_ARCHIVES["jp4"]["sha256"],
    )
    install_jp4_from_rar(extractor, jp4_arc, cstrike_dir)

    for key in REQUIRED_ZOMBIE_MODELS:
        spec = UPSTREAM_ASSET_ARCHIVES[key]
        arc = os.path.join(cache_dir, spec["filename"])
        download_file(spec["url"], arc, spec["sha256"])
        install_player_model_from_rar(extractor, arc, cstrike_dir, spec["player_model"])

    claw_spec = UPSTREAM_ASSET_ARCHIVES["v_claw"]
    claw_arc = os.path.join(cache_dir, claw_spec["filename"])
    download_file(claw_spec["url"], claw_arc, claw_spec["sha256"])
    install_claws_from_rar(extractor, claw_arc, cstrike_dir)

    validate_installed_assets(cstrike_dir)
    log("Custom models and ze_jurassicpark4 installed and validated.")
    return 0


def collect_pack_files(cstrike_dir: str) -> list[str]:
    """Collect relative cstrike/ paths for custom ZE models, maps, sounds, and graphs."""
    rels: set[str] = set()
    patterns = [
        "models/player/reze_*/*.mdl",
        "models/reze/*.mdl",
        "maps/ze_*.*",
        "models/ze_*/*",
        "sound/ze_*/*",
        "gfx/env/clear*.tga",
        "addons/yapb/data/graph/ze_*.graph",
        "addons/yapb/data/train/ze_*.*",
    ]
    for pat in patterns:
        for abs_p in glob.glob(os.path.join(cstrike_dir, pat)):
            if os.path.isfile(abs_p):
                rels.add(os.path.relpath(abs_p, cstrike_dir).replace("\\", "/"))

    # Also include dependencies explicitly listed in maps/ze_*.res
    for res_path in glob.glob(os.path.join(cstrike_dir, "maps/ze_*.res")):
        with open(res_path, "r", encoding="utf-8", errors="replace") as fh:
            for raw in fh:
                line = raw.strip()
                if not line or line.startswith("//"):
                    continue
                rel = line.replace("\\", "/").lstrip("/")
                if os.path.basename(rel).lower() in STOCK_WADS:
                    continue
                try:
                    candidate = ensure_safe_child(cstrike_dir, rel)
                except ValueError:
                    continue
                if os.path.isfile(candidate):
                    rels.add(rel)

    filtered = [
        r
        for r in sorted(rels)
        if not r.lower().endswith(".ztmp") and os.path.basename(r).lower() != "thumbs.db"
    ]
    return filtered


def upload_gitlab_package_file(url: str, file_path: str, token: str) -> None:
    with open(file_path, "rb") as fh:
        data = fh.read()
    req = urllib.request.Request(
        url,
        data=data,
        method="PUT",
        headers={
            "PRIVATE-TOKEN": token,
            "User-Agent": USER_AGENT,
            "Content-Type": "application/octet-stream",
        },
    )
    with urllib.request.urlopen(req, timeout=120) as resp:
        if resp.status not in (200, 201):
            raise RuntimeError(f"Upload failed with HTTP {resp.status} for {url}")


def cmd_pack_assets(args: argparse.Namespace) -> int:
    cstrike_dir = os.path.abspath(args.cstrike_dir)
    out_path = os.path.abspath(args.output)
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    rel_files = collect_pack_files(cstrike_dir)
    if not rel_files:
        raise RuntimeError(f"No custom ZE assets found under {cstrike_dir}")

    with tarfile.open(out_path, "w:gz") as tf:
        for rel in rel_files:
            tf.add(os.path.join(cstrike_dir, rel), arcname=rel)

    digest = sha256_file(out_path)
    sha_path = out_path + ".sha256"
    with open(sha_path, "w", encoding="utf-8") as fh:
        fh.write(f"{digest}  {os.path.basename(out_path)}\n")

    log(f"Packed {len(rel_files)} custom asset file(s) -> {out_path}")
    log(f"SHA256: {digest} (wrote {sha_path})")

    if args.publish:
        pkg_base = os.environ.get("REZE_ASSETS_PACKAGE_URL", DEFAULT_ASSETS_PACKAGE_BASE).rstrip("/")
        token = os.environ.get("GITLAB_TOKEN", "").strip()
        tar_url = f"{pkg_base}/{os.path.basename(out_path)}"
        sha_url = f"{pkg_base}/{os.path.basename(sha_path)}"
        if token:
            log(f"Publishing {os.path.basename(out_path)} to GitLab Generic Package Registry...")
            upload_gitlab_package_file(tar_url, out_path, token)
            upload_gitlab_package_file(sha_url, sha_path, token)
            log(f"Published: {tar_url}")
        else:
            print(
                f"GITLAB_TOKEN is not set. Publish manually with:\n"
                f"  curl --fail --header \"PRIVATE-TOKEN: $GITLAB_TOKEN\" "
                f"--upload-file \"{out_path}\" \"{tar_url}\" && \\\n"
                f"  curl --fail --header \"PRIVATE-TOKEN: $GITLAB_TOKEN\" "
                f"--upload-file \"{sha_path}\" \"{sha_url}\""
            )
    return 0


def detect_primary_ipv4() -> str:
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        sock.connect(("1.1.1.1", 80))
        ip = sock.getsockname()[0]
        if ip and not ip.startswith("127."):
            return ip
    except OSError:
        pass
    finally:
        sock.close()
    return "127.0.0.1"


def patch_liblist_gam(liblist_path: str) -> None:
    lines: list[str] = []
    if os.path.isfile(liblist_path):
        with open(liblist_path, "r", encoding="utf-8", errors="replace") as fh:
            lines = fh.read().splitlines()
    else:
        lines = [
            'game "Counter-Strike"',
            'version "1.6"',
            'type "multiplayer_only"',
            'mpentity "info_player_start"',
            'gamedll "dlls\\mp.dll"',
        ]

    seen_gamedll = False
    seen_edicts = False
    out: list[str] = []
    for line in lines:
        if re.match(r"^\s*gamedll_linux\b", line):
            out.append('gamedll_linux "addons/metamod/metamod_i386.so"')
            seen_gamedll = True
        elif re.match(r"^\s*edicts\b", line):
            out.append('edicts\t"1800"')
            seen_edicts = True
        else:
            out.append(line)
    if not seen_gamedll:
        out.append('gamedll_linux "addons/metamod/metamod_i386.so"')
    if not seen_edicts:
        out.append('edicts\t"1800"')

    with open(liblist_path, "w", encoding="utf-8") as fh:
        fh.write("\n".join(out) + "\n")


def ensure_admin_steamid(users_ini: str, steamid: str) -> None:
    sid = steamid.strip()
    if not STEAMID_RE.match(sid):
        raise ValueError(
            f"Invalid SteamID {sid!r}; expected format like STEAM_0:1:12345678 or VALVE_0:0:12345"
        )
    existing = ""
    if os.path.isfile(users_ini):
        with open(users_ini, "r", encoding="utf-8", errors="replace") as fh:
            existing = fh.read()
    for line in existing.splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith(";") or stripped.startswith("//"):
            continue
        if f'"{sid}"' in stripped:
            return
    with open(users_ini, "a", encoding="utf-8") as fh:
        if existing and not existing.endswith("\n"):
            fh.write("\n")
        fh.write(f'"{sid}" "" "abcdefghijklmnopqrstu" "ce"\n')


def write_server_cfg(cfg_path: str, public_ip: str, fastdl_port: int) -> None:
    rcon_pw = secrets.token_urlsafe(18)
    content = (
        "// Counter-Strike 1.6 ReHLDS + ReGameDLL_CS + ReZE Server Configuration\n"
        'hostname "ReZE Zombie Escape Server"\n'
        f'rcon_password "{rcon_pw}"\n\n'
        "// Core Performance & Tickrate (paired with -pingboost 3 in start.sh)\n"
        "sys_ticrate 1000\n"
        "fps_max 1000\n"
        "sv_maxrate 100000\n"
        "sv_minrate 25000\n"
        "sv_maxupdaterate 102\n"
        "sv_minupdaterate 30\n"
        "sv_maxcmdrate 102\n"
        "sv_mincmdrate 30\n\n"
        "// ReHLDS Tuning\n"
        "sv_rehlds_hull_caching 1\n"
        'sv_rehlds_userinfo_transmitted_fields "\\name\\model\\*sid"\n'
        "sv_rehlds_movecmd_max_rate 400\n"
        "sv_rehlds_stringcmd_max_rate 400\n"
        "sv_rehlds_force_dlmax 1\n"
        "sv_rehlds_send_mapcycle 0\n"
        "sv_rehlds_maxclients_from_single_ip 10\n\n"
        "// FastDL HTTP Asset Server (backed by scripts/fastdl.py)\n"
        "sv_allowdownload 1\n"
        "sv_allowupload 1\n"
        f'sv_downloadurl "http://{public_ip}:{fastdl_port}/cstrike/"\n\n'
        "// ReZE Native Cvars\n"
        'reze_native_standalone "1"\n'
        'reze_enable_selftests "0"\n\n'
        "// Gameplay & Voice\n"
        "sv_voiceenable 1\n"
        "sv_voicecodec voice_silk\n"
        "sv_voicequality 5\n"
        "sv_aim 0\n"
        "sv_cheats 0\n"
        "sv_lan 0\n"
        "pausable 0\n"
        "mp_timelimit 0\n"
        "mp_freezetime 0\n"
        "mp_buytime -1\n"
        "mp_startmoney 16000\n"
        "mp_autoteambalance 0\n"
        "mp_limitteams 0\n"
        "log on\n"
        'mapchangecfgfile "server.cfg"\n'
        "exec listip.cfg\n"
        "exec banned.cfg\n"
    )
    fd = os.open(cfg_path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        fh.write(content)


def cmd_configure_cstrike(args: argparse.Namespace) -> int:
    repo_root = os.path.abspath(args.repo_root)
    hlds_dir = os.path.abspath(args.hlds_dir)
    cstrike_dir = os.path.join(hlds_dir, "cstrike")
    os.makedirs(cstrike_dir, exist_ok=True)

    # 1. steam_appid.txt
    appid_path = os.path.join(hlds_dir, "steam_appid.txt")
    current_appid = ""
    if os.path.isfile(appid_path):
        with open(appid_path, "r", encoding="utf-8", errors="ignore") as fh:
            current_appid = fh.read().strip()
    if current_appid != "10":
        with open(appid_path, "w", encoding="utf-8") as fh:
            fh.write("10\n")

    # 2. liblist.gam
    patch_liblist_gam(os.path.join(cstrike_dir, "liblist.gam"))

    # 3. Metamod plugins.ini
    meta_dir = os.path.join(cstrike_dir, "addons/metamod")
    os.makedirs(meta_dir, exist_ok=True)
    plugins_ini = os.path.join(meta_dir, "plugins.ini")
    tpl_name = "plugins-metamod-native.ini" if args.no_amxx else "plugins-metamod-coexistence.ini"
    tpl_path = os.path.join(repo_root, "configs", tpl_name)
    needs_plugins_ini = args.force_configs or not os.path.isfile(plugins_ini)
    if needs_plugins_ini:
        shutil.copy2(tpl_path, plugins_ini)
        if args.with_yapb:
            with open(plugins_ini, "a", encoding="utf-8") as fh:
                fh.write("linux addons/yapb/bin/yapb.so\n")
    else:
        log("Preserving existing Metamod plugins.ini (use --force-configs to replace it).")

    # 4. server.cfg (preserve user edits unless missing or --force-configs)
    server_cfg = os.path.join(cstrike_dir, "server.cfg")
    if args.force_configs or not os.path.isfile(server_cfg):
        public_ip = args.public_ip.strip() if args.public_ip else detect_primary_ipv4()
        write_server_cfg(server_cfg, public_ip, args.fastdl_port)
        log(f"Generated server.cfg (FastDL=http://{public_ip}:{args.fastdl_port}/cstrike/, chmod 0600)")

    # 5. ReZE zero-AMXX users.ini + optional --admin-steamid
    reze_cfg_dir = os.path.join(cstrike_dir, "addons/reze/configs")
    os.makedirs(reze_cfg_dir, exist_ok=True)
    users_ini = os.path.join(reze_cfg_dir, "users.ini")
    users_example = os.path.join(repo_root, "configs/users.ini.example")
    if (args.force_configs or not os.path.isfile(users_ini)) and os.path.isfile(users_example):
        shutil.copy2(users_example, users_ini)
    if args.admin_steamid:
        ensure_admin_steamid(users_ini, args.admin_steamid)
        log(f"Registered admin SteamID in {users_ini}: {args.admin_steamid}")

    # 6. mapcycle.txt
    if os.path.isfile(os.path.join(cstrike_dir, "maps/ze_jurassicpark4.bsp")):
        mapcycle = os.path.join(cstrike_dir, "mapcycle.txt")
        lines: list[str] = []
        if os.path.isfile(mapcycle):
            with open(mapcycle, "r", encoding="utf-8", errors="replace") as fh:
                lines = [ln.strip() for ln in fh.read().splitlines() if ln.strip()]
        if "ze_jurassicpark4" not in lines:
            lines.insert(0, "ze_jurassicpark4")
            with open(mapcycle, "w", encoding="utf-8") as fh:
                fh.write("\n".join(lines) + "\n")

    return 0


def parse_sha256sums(text: str) -> dict[str, str]:
    sums: dict[str, str] = {}
    for line in text.splitlines():
        parts = line.strip().split()
        if len(parts) >= 2:
            sums[os.path.basename(parts[1])] = parts[0]
    return sums


def cmd_install_prebuilt_reze(args: argparse.Namespace) -> int:
    repo_root = os.path.abspath(args.repo_root)
    cache_dir = os.path.abspath(args.cache_dir)
    os.makedirs(cache_dir, exist_ok=True)

    with open(os.path.join(repo_root, "VERSION"), "r", encoding="utf-8") as fh:
        version = fh.read().strip()
    tag = f"v{version}"
    pkg_base = (
        f"https://gitlab.com/api/v4/projects/{DEFAULT_GITLAB_PROJECT_ID}"
        f"/packages/generic/reze-native"
    )
    sums_path = os.path.join(cache_dir, f"SHA256SUMS-{tag}.txt")
    if not download_file(f"{pkg_base}/{tag}/SHA256SUMS.txt", sums_path, retries=2, timeout=20):
        rel_api = f"https://gitlab.com/api/v4/projects/{DEFAULT_GITLAB_PROJECT_ID}/releases?per_page=1"
        req = urllib.request.Request(rel_api, headers={"User-Agent": USER_AGENT})
        with urllib.request.urlopen(req, timeout=20) as resp:
            releases = json.loads(resp.read().decode("utf-8"))
        if not releases:
            raise RuntimeError("No published GitLab releases found for prebuilt ReZE Native binary")
        tag = releases[0]["tag_name"]
        sums_path = os.path.join(cache_dir, f"SHA256SUMS-{tag}.txt")
        if not download_file(f"{pkg_base}/{tag}/SHA256SUMS.txt", sums_path, retries=2, timeout=20):
            raise RuntimeError(f"SHA256SUMS.txt missing for release {tag}")

    with open(sums_path, "r", encoding="utf-8") as fh:
        sums = parse_sha256sums(fh.read())

    bundle_name = f"reze-native-{tag}.tar.gz"
    expected_sha = sums.get(bundle_name, "")
    if not expected_sha:
        raise RuntimeError(f"Checksum for {bundle_name} missing in SHA256SUMS.txt")

    bundle_path = os.path.join(cache_dir, bundle_name)
    log(f"Downloading prebuilt ReZE Native {tag} ({bundle_name})...")
    download_file(f"{pkg_base}/{tag}/{bundle_name}", bundle_path, expected_sha256=expected_sha)

    with tempfile.TemporaryDirectory(prefix="reze-prebuilt-") as tmp:
        safe_extract_tar(bundle_path, tmp)
        so_src = os.path.join(tmp, "addons/reze/dlls/reze_mm_i386.so")
        if not os.path.isfile(so_src):
            raise RuntimeError(f"reze_mm_i386.so missing inside {bundle_name}")
        build_so = os.path.join(repo_root, "build/native/reze_mm_i386.so")
        os.makedirs(os.path.dirname(build_so), exist_ok=True)
        shutil.copy2(so_src, build_so)
        os.chmod(build_so, 0o755)
        log(f"Installed prebuilt binary -> {build_so}")
    return 0


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description="ReZE server stack & asset installer helper")
    sub = p.add_subparsers(dest="command", required=True)

    p_steam = sub.add_parser("install-steamcmd", help="Repair SteamCMD using Valve's verified HTTPS packages")
    p_steam.add_argument("--steamcmd-dir", required=True)
    p_steam.add_argument("--cache-dir", required=True)

    p_stack = sub.add_parser("install-stack", help="Install ReHLDS, ReGameDLL_CS, Metamod-R, optional YaPB/AMXX")
    p_stack.add_argument("--hlds-dir", required=True)
    p_stack.add_argument("--cache-dir", required=True)
    p_stack.add_argument("--no-amxx", action="store_true")
    p_stack.add_argument("--force-configs", action="store_true")
    p_stack.add_argument("--with-yapb", action="store_true")

    p_assets = sub.add_parser("install-assets", help="Install custom zombie models, claws, and ze_jurassicpark4")
    p_assets.add_argument("--cstrike-dir", required=True)
    p_assets.add_argument("--cache-dir", required=True)
    p_assets.add_argument("--assets-archive", default="")
    p_assets.add_argument("--force", action="store_true")
    p_assets.add_argument("--with-yapb", action="store_true")

    p_pack = sub.add_parser("pack-assets", help="Bundle local custom assets into a portable .tar.gz")
    p_pack.add_argument("--cstrike-dir", required=True)
    p_pack.add_argument("--output", required=True)
    p_pack.add_argument("--publish", action="store_true")

    p_cfg = sub.add_parser("configure-cstrike", help="Idempotently configure liblist.gam, plugins.ini, server.cfg, users.ini")
    p_cfg.add_argument("--repo-root", required=True)
    p_cfg.add_argument("--hlds-dir", required=True)
    p_cfg.add_argument("--no-amxx", action="store_true")
    p_cfg.add_argument("--force-configs", action="store_true")
    p_cfg.add_argument("--with-yapb", action="store_true")
    p_cfg.add_argument("--admin-steamid", default="")
    p_cfg.add_argument("--public-ip", default="")
    p_cfg.add_argument("--fastdl-port", type=int, default=8080)

    p_pre = sub.add_parser("install-prebuilt-reze", help="Download SHA256-verified prebuilt reze_mm_i386.so")
    p_pre.add_argument("--repo-root", required=True)
    p_pre.add_argument("--cache-dir", required=True)

    return p


def main(argv: Iterable[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(list(argv) if argv is not None else None)
    if args.command == "install-steamcmd":
        return cmd_install_steamcmd(args)
    if args.command == "install-stack":
        return cmd_install_stack(args)
    if args.command == "install-assets":
        return cmd_install_assets(args)
    if args.command == "pack-assets":
        return cmd_pack_assets(args)
    if args.command == "configure-cstrike":
        return cmd_configure_cstrike(args)
    if args.command == "install-prebuilt-reze":
        return cmd_install_prebuilt_reze(args)
    raise AssertionError(f"Unhandled command: {args.command}")


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as exc:  # noqa: BLE001
        print(f"[install] ERROR: {exc}", file=sys.stderr)
        sys.exit(1)
