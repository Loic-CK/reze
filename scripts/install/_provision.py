"""SteamCMD, server stack, and prebuilt ReZE provisioning."""

from __future__ import annotations

import argparse
import os
import platform
import re
import shutil
import stat
import tempfile
import time
import urllib.error
import urllib.request
from types import ModuleType


_SEMVER_RE = re.compile(
    r"^v?(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)"
    r"(-(beta|rc)\.(0|[1-9][0-9]*))?$"
)


def parse_steamcmd_manifest(
    text: str,
    channel: str = "linux",
    cdns: dict[str, str] | None = None,
) -> list[dict[str, str]]:
    """Read only the known Linux SteamCMD packages from Valve's HTTPS manifest."""
    known_channels = cdns or {
        "linux": "https://steamcdn-a.akamaihd.net/client",
        "steamrt64": "https://client-update.steamstatic.com",
    }
    if channel not in known_channels:
        raise ValueError(f"Unsupported SteamCMD channel: {channel}")
    packages = []
    names = (
        "steamcmd_public_all",
        f"steamcmd_bins_{channel}",
        f"steamcmd_siteserverui_{channel}",
        f"steamcmd_{channel}",
    )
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


def cmd_install_steamcmd(args: argparse.Namespace, api: ModuleType) -> int:
    """Repair the obsolete 2017 bootstrapper using only Valve's HTTPS packages."""
    steamcmd_dir = os.path.abspath(args.steamcmd_dir)
    cache_dir = os.path.abspath(args.cache_dir)
    os.makedirs(steamcmd_dir, exist_ok=True)
    os.makedirs(cache_dir, exist_ok=True)
    channel = "steamrt64" if platform.machine() == "x86_64" else "linux"
    cdn = api.STEAMCMD_CDNS[channel]
    binary_dir = "linux64" if channel == "steamrt64" else "linux32"
    manifest_url = f"{cdn}/steam_cmd_{channel}"
    manifest = ""
    last_err: Exception | None = None
    for attempt in range(1, 4):
        try:
            req = urllib.request.Request(
                manifest_url, headers={"User-Agent": api.USER_AGENT}
            )
            with urllib.request.urlopen(req, timeout=45) as response:
                manifest = response.read(256 * 1024).decode("utf-8")
            break
        except (urllib.error.URLError, OSError) as exc:
            last_err = exc
            if attempt < 3:
                api.warn(
                    f"SteamCMD manifest fetch failed (attempt {attempt}/3) from "
                    f"{manifest_url}: {exc}; retrying..."
                )
                time.sleep(attempt)
    else:
        raise RuntimeError(
            f"Failed fetching SteamCMD manifest from {manifest_url}: {last_err}"
        )
    packages = api.parse_steamcmd_manifest(manifest, channel)
    with tempfile.TemporaryDirectory(prefix="steamcmd-", dir=cache_dir) as stage:
        for package in packages:
            archive = os.path.join(cache_dir, package["filename"])
            api.log(f"Downloading official SteamCMD package {package['filename']}...")
            if not api.download_file(
                f"{cdn}/{package['filename']}", archive, package["sha256"]
            ):
                raise RuntimeError(
                    f"Official SteamCMD package unavailable: {package['filename']}"
                )
            api.safe_extract_zip(archive, stage)
        for required in (
            "steamcmd.sh",
            f"{binary_dir}/steamcmd",
            f"{binary_dir}/steamclient.so",
        ):
            if not os.path.isfile(os.path.join(stage, required)):
                raise RuntimeError(f"Official SteamCMD packages are missing {required}")
        for root, _, files in os.walk(stage):
            for name in files:
                source = os.path.join(root, name)
                target = api.ensure_safe_child(
                    steamcmd_dir, os.path.relpath(source, stage)
                )
                os.makedirs(os.path.dirname(target), exist_ok=True)
                if os.path.isfile(target):
                    os.chmod(target, os.stat(target).st_mode | stat.S_IWUSR)
                shutil.copy2(source, target)
    api.ensure_executable(os.path.join(steamcmd_dir, "steamcmd.sh"))
    api.ensure_executable(os.path.join(steamcmd_dir, binary_dir, "steamcmd"))
    package_dir = os.path.join(steamcmd_dir, "package")
    os.makedirs(package_dir, exist_ok=True)
    with open(
        os.path.join(package_dir, f"steam_cmd_{channel}.installed"),
        "w",
        encoding="utf-8",
    ) as fh:
        fh.write(manifest)
    api.log("Repaired SteamCMD from Valve's HTTPS CDN with manifest SHA-256 verification.")
    return 0


def cmd_install_stack(args: argparse.Namespace, api: ModuleType) -> int:
    """Install the pinned GoldSrc stack with optional YaPB and AMXX, preserving selected configs."""
    hlds_dir = os.path.abspath(args.hlds_dir)
    cstrike_dir = os.path.join(hlds_dir, "cstrike")
    cache_dir = os.path.abspath(args.cache_dir)
    os.makedirs(cstrike_dir, exist_ok=True)
    os.makedirs(cache_dir, exist_ok=True)

    rehlds_info = api.STACK_ARTIFACTS["rehlds"]
    rehlds_zip = os.path.join(cache_dir, rehlds_info["filename"])
    api.log(f"Installing ReHLDS {rehlds_info['version']}...")
    if not api.download_file(rehlds_info["url"], rehlds_zip, rehlds_info["sha256"]):
        raise RuntimeError(
            f"ReHLDS {rehlds_info['version']} unavailable at {rehlds_info['url']}"
        )
    api.safe_extract_zip(rehlds_zip, hlds_dir, prefix="bin/linux32/")
    for exe in ("hlds_linux", "hltv", "hlds_run"):
        api.ensure_executable(os.path.join(hlds_dir, exe))

    regame_info = api.STACK_ARTIFACTS["regamedll"]
    regame_zip = os.path.join(cache_dir, regame_info["filename"])
    api.log(f"Installing ReGameDLL_CS {regame_info['version']}...")
    if not api.download_file(regame_info["url"], regame_zip, regame_info["sha256"]):
        raise RuntimeError(
            f"ReGameDLL_CS {regame_info['version']} unavailable at {regame_info['url']}"
        )
    api.safe_extract_zip(regame_zip, cstrike_dir, prefix="bin/linux32/cstrike/")

    meta_info = api.STACK_ARTIFACTS["metamod"]
    meta_zip = os.path.join(cache_dir, meta_info["filename"])
    api.log(f"Installing Metamod-R {meta_info['version']}...")
    if not api.download_file(meta_info["url"], meta_zip, meta_info["sha256"]):
        raise RuntimeError(
            f"Metamod-R {meta_info['version']} unavailable at {meta_info['url']}"
        )
    meta_cfg_exists = os.path.isfile(
        os.path.join(cstrike_dir, "addons/metamod/config.ini")
    )

    def skip_meta(rel: str) -> bool:
        if not rel.startswith("addons/metamod/") or rel.endswith(".dll"):
            return True
        if (
            rel == "addons/metamod/config.ini"
            and meta_cfg_exists
            and not args.force_configs
        ):
            return True
        return False

    api.safe_extract_zip(meta_zip, cstrike_dir, skip_fn=skip_meta)

    if args.with_yapb:
        yapb_info = api.STACK_ARTIFACTS["yapb"]
        yapb_txz = os.path.join(cache_dir, yapb_info["filename"])
        api.log(f"Installing YaPB {yapb_info['version']}...")
        if not api.download_file(yapb_info["url"], yapb_txz, yapb_info["sha256"]):
            tried_urls = api.get_yapb_urls() if hasattr(api, "get_yapb_urls") else [yapb_info["url"]]
            raise RuntimeError(
                f"Failed to download YaPB {yapb_info['version']} from {', '.join(tried_urls)}"
            )
        yapb_cfg_path = os.path.join(cstrike_dir, "addons/yapb/conf/yapb.cfg")
        yapb_custom_path = os.path.join(
            cstrike_dir, "addons/yapb/conf/custom.cfg"
        )
        yapb_cfg_exists = os.path.isfile(yapb_cfg_path)
        yapb_custom_exists = os.path.isfile(yapb_custom_path)

        def skip_yapb(rel: str) -> bool:
            return (
                rel == "addons/yapb/conf/yapb.cfg" and yapb_cfg_exists
            ) or (
                rel == "addons/yapb/conf/custom.cfg" and yapb_custom_exists
            )

        api.safe_extract_tar(yapb_txz, cstrike_dir, skip_fn=skip_yapb)
        if not yapb_cfg_exists:
            api.patch_yapb_cfg(yapb_cfg_path)
        api.patch_yapb_custom_cfg(yapb_custom_path)

    if not args.no_amxx:
        amxx_dir = os.path.join(cstrike_dir, "addons/amxmodx")
        preserved_files = {}
        for rel_cfg in (
            "configs/users.ini",
            "configs/plugins.ini",
            "configs/modules.ini",
            "configs/amxx.cfg",
        ):
            full = os.path.join(amxx_dir, rel_cfg)
            if os.path.isfile(full) and not args.force_configs:
                with open(full, "rb") as fh:
                    preserved_files[full] = fh.read()

        for key in ("amxx_base", "amxx_cstrike"):
            info = api.STACK_ARTIFACTS[key]
            arc = os.path.join(cache_dir, info["filename"])
            api.log(f"Installing AMX Mod X ({key}) {info['version']}...")
            if not api.download_file(info["url"], arc, info["sha256"]):
                raise RuntimeError(
                    f"AMX Mod X ({key}) {info['version']} unavailable from {info['url']}"
                    + (
                        f" (fallbacks: {', '.join(info['fallback_urls'])})"
                        if info.get("fallback_urls")
                        else ""
                    )
                )
            api.safe_extract_tar(arc, cstrike_dir)

        reapi_info = api.STACK_ARTIFACTS["reapi"]
        reapi_zip = os.path.join(cache_dir, reapi_info["filename"])
        api.log(f"Installing ReAPI {reapi_info['version']}...")
        if not api.download_file(reapi_info["url"], reapi_zip, reapi_info["sha256"]):
            raise RuntimeError(
                f"ReAPI {reapi_info['version']} unavailable at {reapi_info['url']}"
            )
        api.safe_extract_zip(
            reapi_zip,
            cstrike_dir,
            skip_fn=lambda rel: (
                not rel.startswith("addons/amxmodx/") or rel.endswith(".dll")
            ),
        )

        for full, content in preserved_files.items():
            os.makedirs(os.path.dirname(full), exist_ok=True)
            with open(full, "wb") as fh:
                fh.write(content)
        api.ensure_amxx_module_enabled(
            os.path.join(amxx_dir, "configs/modules.ini"), "reapi"
        )

    return 0


def parse_sha256sums(text: str) -> dict[str, str]:
    """Return checksum entries keyed by the basename in each valid SHA256SUMS line."""
    sums: dict[str, str] = {}
    for line in text.splitlines():
        parts = line.strip().split()
        if len(parts) >= 2:
            sums[os.path.basename(parts[1])] = parts[0]
    return sums


def cmd_install_prebuilt_reze(args: argparse.Namespace, api: ModuleType) -> int:
    """Install the verified prebuilt native library for the exact checkout VERSION."""
    repo_root = os.path.abspath(args.repo_root)
    cache_dir = os.path.abspath(args.cache_dir)
    os.makedirs(cache_dir, exist_ok=True)

    with open(os.path.join(repo_root, "VERSION"), "r", encoding="utf-8") as fh:
        version = fh.read().strip()
    if not _SEMVER_RE.fullmatch(version):
        raise RuntimeError(f"Invalid VERSION value: {version!r}")
    tag = version if version.startswith("v") else f"v{version}"
    pkg_base = (
        f"https://gitlab.com/api/v4/projects/{api.DEFAULT_GITLAB_PROJECT_ID}"
        f"/packages/generic/reze-native"
    )
    sums_path = os.path.join(cache_dir, f"SHA256SUMS-{tag}.txt")
    if not api.download_file(
        f"{pkg_base}/{tag}/SHA256SUMS.txt", sums_path, retries=2, timeout=20
    ):
        raise RuntimeError(
            f"Prebuilt ReZE Native artifacts missing for exact checkout tag {tag}; "
            "build from source or select that immutable release tag"
        )

    with open(sums_path, "r", encoding="utf-8") as fh:
        sums = api.parse_sha256sums(fh.read())

    bundle_name = f"reze-native-{tag}.tar.gz"
    expected_sha = sums.get(bundle_name, "")
    if not expected_sha:
        raise RuntimeError(f"Checksum for {bundle_name} missing in SHA256SUMS.txt")

    bundle_path = os.path.join(cache_dir, bundle_name)
    bundle_url = f"{pkg_base}/{tag}/{bundle_name}"
    api.log(f"Downloading prebuilt ReZE Native {tag} ({bundle_name})...")
    if not api.download_file(
        bundle_url,
        bundle_path,
        expected_sha256=expected_sha,
    ):
        raise RuntimeError(
            f"Prebuilt ReZE Native bundle {bundle_name} unavailable at {bundle_url}"
        )

    with tempfile.TemporaryDirectory(prefix="reze-prebuilt-") as tmp:
        api.safe_extract_tar(bundle_path, tmp)
        so_src = os.path.join(tmp, "addons/reze/dlls/reze_mm_i386.so")
        if not os.path.isfile(so_src):
            raise RuntimeError(f"reze_mm_i386.so missing inside {bundle_name}")
        build_so = os.path.join(repo_root, "build/native/reze_mm_i386.so")
        os.makedirs(os.path.dirname(build_so), exist_ok=True)
        shutil.copy2(so_src, build_so)
        os.chmod(build_so, 0o755)
        api.log(f"Installed prebuilt binary -> {build_so}")

        # Stage the Escapers-Zone AMXX compat module when the bundle ships it.
        # scripts/deploy.sh consumes build/native/reze_ez_amxx_i386.so and
        # installs it into addons/amxmodx/modules/ only where AMXX coexistence
        # is enabled, so zero-AMXX installs are unaffected.
        ez_src = os.path.join(tmp, "addons/amxmodx/modules/reze_ez_amxx_i386.so")
        if os.path.isfile(ez_src):
            ez_dst = os.path.join(repo_root, "build/native/reze_ez_amxx_i386.so")
            shutil.copy2(ez_src, ez_dst)
            os.chmod(ez_dst, 0o755)
            api.log(f"Installed prebuilt AMXX compat module -> {ez_dst}")
    return 0
