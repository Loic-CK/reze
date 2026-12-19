#!/usr/bin/env python3
"""ReZE full-stack engine, custom asset, and cstrike config installer.

Compatibility façade invoked by scripts/install.sh (and unit tests). The
implementation is split into cohesive modules under scripts/install/.
"""

from __future__ import annotations

import argparse
import os
import re
import shutil
import subprocess
import sys
from typing import Callable, Iterable, Sequence

if __package__:
    from .install import _assets, _common, _config, _dependencies, _ez_items, _provision
else:
    SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
    if SCRIPT_DIR not in sys.path:
        sys.path.insert(0, SCRIPT_DIR)
    from install import _assets, _common, _config, _dependencies, _ez_items, _provision


USER_AGENT = _common.DEFAULT_USER_AGENT
DEFAULT_GITLAB_PROJECT_ID = "89494150"
DEFAULT_ASSETS_VERSION = "1.0.0"
DEFAULT_ASSETS_URL = (
    f"https://gitlab.com/api/v4/projects/{DEFAULT_GITLAB_PROJECT_ID}"
    f"/packages/generic/reze-assets/{DEFAULT_ASSETS_VERSION}"
    f"/reze-assets-{DEFAULT_ASSETS_VERSION}.tar.gz"
)
DEFAULT_ASSETS_SHA256 = (
    "a5f3b162830ff8a1fbe7dbf81aa4f3ad6302a6561a4c94b9ab9d84da07dcfd94"
)
DEFAULT_ASSETS_PACKAGE_BASE = (
    f"https://gitlab.com/api/v4/projects/{DEFAULT_GITLAB_PROJECT_ID}"
    f"/packages/generic/reze-assets/{DEFAULT_ASSETS_VERSION}"
)
DEFAULT_YAPB_MIRROR_URL = (
    f"https://gitlab.com/api/v4/projects/{DEFAULT_GITLAB_PROJECT_ID}"
    "/packages/generic/yapb/4.8.1439/yapb-4.8.1439-linux.tar.xz"
)
DEFAULT_AMXX_BASE_MIRROR_URL = (
    f"https://gitlab.com/api/v4/projects/{DEFAULT_GITLAB_PROJECT_ID}"
    "/packages/generic/amxmodx/1.10.0-git5488/amxmodx-1.10.0-git5488-base-linux.tar.gz"
)
DEFAULT_AMXX_CSTRIKE_MIRROR_URL = (
    f"https://gitlab.com/api/v4/projects/{DEFAULT_GITLAB_PROJECT_ID}"
    "/packages/generic/amxmodx/1.10.0-git5488/amxmodx-1.10.0-git5488-cstrike-linux.tar.gz"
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
        "version": "4.8.1439",
        "filename": "yapb-4.8.1439-linux.tar.xz",
        "url": "https://github.com/yapb/yapb/releases/download/continuous/yapb-4.8.1439-linux.tar.xz",
        "fallback_urls": [DEFAULT_YAPB_MIRROR_URL],
        "sha256": "6d025bbeb5e714c17a92c8f8c4e088a8904da674a9e0a98acd82d977503f77ba",
        "source_commit": "405709f38268043955c8cba8e22348e10adb0274",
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
        "fallback_urls": [DEFAULT_AMXX_BASE_MIRROR_URL],
        "sha256": "b537f5c5972294afcd5b022e5ffc44627738dfb029ad1b2eab5dc482c8812391",
    },
    "amxx_cstrike": {
        "version": "1.10.0-git5488",
        "filename": "amxmodx-1.10.0-git5488-cstrike-linux.tar.gz",
        "url": "https://www.amxmodx.org/amxxdrop/1.10/amxmodx-1.10.0-git5488-cstrike-linux.tar.gz",
        "fallback_urls": [DEFAULT_AMXX_CSTRIKE_MIRROR_URL],
        "sha256": "8a8078da42220587c264c3bde03a76218edd70fcb62b52647256f5b5047c95ec",
    },
}

JP4_GRAPH_ARTIFACT = {
    "filename": "ze_jurassicpark4.graph",
    "url": "https://raw.githubusercontent.com/yapb/graph/43cc56c584e7678ad7e62c0d13e1697b26474397/graph/ze_jurassicpark4.graph",
    "sha256": "c6cc16c9e062fe286faf52b7289b7f65f913f31a96494597f49c81047cca17df",
    "source_commit": "43cc56c584e7678ad7e62c0d13e1697b26474397",
    "credit": "Ark | Mysticpawn",
    "license": "CC BY-SA 4.0",
}

UPSTREAM_ASSET_ARCHIVES = {
    "jp4": {
        "filename": "110_ze_jurassicpark4.rar",
        "url": "https://gamebanana.com/dl/292479",
        "sha256": "98cbce0f76d9e520fc9607d1bcf1efa052c09709a22e0f2c947a2a3314446ce3",
    },
    "ze_parkour_fabi": {
        "filename": "ze_parkour_fabi.rar",
        "url": "https://gamebanana.com/dl/293755",
        "sha256": "df6656d22475b74c0c6f8faaa7804b660c5e0697e6294fbadd93671192759b28",
    },
    "ze_potc_fabi": {
        "filename": "ze_potc_fabi.rar",
        "url": "https://gamebanana.com/dl/285880",
        "sha256": "5715c3aac7b6ce937dc653af371929e9ab8644ced75eb2e6b9bca98f0fe26303",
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

EZ_REBUILD_HEADERS_ARCHIVE = {
    "filename": "zombie_escape_headers-3c8056dae036.tar.gz",
    "url": "https://github.com/z0h1r-LK/Zombie_Escape/archive/3c8056dae03623961a98af28089e6743780a4c68.tar.gz",
    "sha256": "c3d291040477900b86e6468dd3768d7e6c20be8c3ccbd418fb0834c3a2c139db",
}

EZ_EXTRA_ITEM_ARCHIVES = {
    "ez_laser_minigun": {
        "filename": "ez_laser_minigun.zip",
        "url": "https://escapers-zone.net/download/file.php?id=309",
        "sha256": "67186209ce902465ce6d0d5a00563aea6635569523ed36be3b32242b32e0f422",
        "plugin": "ze_extra_vip_laser_minigun.amxx",
        "required_models": [
            "models/zombie_escape/v_laserminigun.mdl",
            "models/zombie_escape/p_laserminiguna.mdl",
            "models/zombie_escape/p_laserminigunb.mdl",
            "models/zombie_escape/w_laserminigun.mdl",
        ],
    },
    "ez_m4_dark_knight": {
        "filename": "ez_m4_dark_knight.7z",
        "url": "https://escapers-zone.net/download/file.php?id=1386",
        "sha256": "3044ab23be38afab1b3ea2d7800ca3d1164c474895fd46f10580ec80eb502c18",
        "plugin": "ze_extra_buffm4.amxx",
        "source_sma": "ze_extra_buffm4.sma",
        "required_models": [
            "models/CSO/v_buffm4.mdl",
            "models/CSO/p_buffm4.mdl",
            "models/CSO/w_buffm4.mdl",
        ],
    },
}

EZ_PACK_PATTERNS = _ez_items.EZ_PACK_PATTERNS

REQUIRED_MAPS = (
    "ze_jurassicpark4",
    "ze_parkour_fabi",
    "ze_potc_fabi",
)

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


class _FacadeProxy:
    def __getattr__(self, name: str):
        try:
            return globals()[name]
        except KeyError as exc:
            raise AttributeError(name) from exc


_FACADE_PROXY = _FacadeProxy()


def _facade_api():
    return sys.modules.get(__name__, _FACADE_PROXY)


def log(msg: str) -> None:
    """Write a flushed installer status message to standard output."""
    return _common.log(msg)


def warn(msg: str) -> None:
    """Write a flushed installer warning to standard error."""
    return _common.warn(msg)


def sha256_file(path: str) -> str:
    """Return the lowercase SHA-256 hex digest of ``path``."""
    return _common.sha256_file(path)


def strip_dot_slash(path: str) -> str:
    """Return ``path`` with normalized separators and no leading ``./`` components."""
    return _common.strip_dot_slash(path)


def ensure_safe_child(root_dir: str, rel_path: str) -> str:
    """Resolve a relative path below a root, raising ``ValueError`` on traversal."""
    return _common.ensure_safe_child(root_dir, rel_path)


def validate_goldsrc_mdl(path: str) -> bool:
    """Return whether ``path`` has the expected GoldSrc StudioMDL v10 header."""
    return _common.validate_goldsrc_mdl(path)


def patch_mdl_header_name(path: str, internal_name: str) -> None:
    """Write a null-padded internal model name into the GoldSrc model header."""
    return _common.patch_mdl_header_name(path, internal_name)


def validate_goldsrc_bsp(path: str) -> bool:
    """Return whether ``path`` has the minimum size and GoldSrc BSP v30 header."""
    return _common.validate_goldsrc_bsp(path)


def get_yapb_urls() -> list[str]:
    """Return ordered YaPB download URLs honoring ``REZE_YAPB_MIRROR_URL``."""
    yapb = STACK_ARTIFACTS["yapb"]
    env_mirror = os.environ.get("REZE_YAPB_MIRROR_URL", "").strip()
    primary = env_mirror or yapb["url"]
    fallbacks = (yapb["url"], *yapb.get("fallback_urls", ())) if env_mirror else yapb.get("fallback_urls", ())
    return _common.normalize_urls(primary, fallbacks)


def download_file(
    url: str | Sequence[str],
    dest_path: str,
    expected_sha256: str = "",
    retries: int = 3,
    timeout: int = 45,
    fallback_urls: Sequence[str] | None = None,
) -> bool:
    """Download and optionally verify a file, returning ``False`` only on HTTP 404.

    Supports ordered multi-URL fallback via a URL sequence or
    ``fallback_urls`` (requiring ``expected_sha256`` so every mirror is
    verified). For the pinned YaPB upstream URL, configured mirror fallbacks
    are automatically appended unless ``fallback_urls`` is explicitly supplied.
    """
    resolved_fallbacks = fallback_urls
    if resolved_fallbacks is None and isinstance(url, str):
        if url == STACK_ARTIFACTS["yapb"]["url"]:
            yapb_urls = get_yapb_urls()
            url = yapb_urls[0]
            resolved_fallbacks = yapb_urls[1:]
        else:
            for spec in STACK_ARTIFACTS.values():
                if url == spec["url"] and spec.get("fallback_urls"):
                    resolved_fallbacks = list(spec["fallback_urls"])
                    break
    return _common.download_file(
        url,
        dest_path,
        expected_sha256,
        retries,
        timeout,
        USER_AGENT,
        sha256_file,
        fallback_urls=resolved_fallbacks,
    )


def safe_extract_zip(
    archive_path: str,
    dest_dir: str,
    prefix: str = "",
    skip_fn: Callable[[str], bool] | None = None,
) -> list[str]:
    """Extract safe ZIP files below a destination and return their relative paths.

    ``prefix`` and ``skip_fn`` select entries, while the facade's safe-child
    validator rejects path traversal.
    """
    return _common.safe_extract_zip(
        archive_path, dest_dir, prefix, skip_fn, ensure_safe_child
    )


def safe_extract_tar(
    archive_path: str,
    dest_dir: str,
    prefix: str = "",
    skip_fn: Callable[[str], bool] | None = None,
) -> list[str]:
    """Extract safe TAR files and directories and return extracted relative files.

    Matching ``prefix`` and ``skip_fn`` are honored, while non-regular file
    members are ignored and path traversal is rejected.
    """
    return _common.safe_extract_tar(
        archive_path,
        dest_dir,
        prefix,
        skip_fn,
        ensure_safe_child,
        strip_dot_slash,
    )


def ensure_executable(path: str) -> None:
    """Add execute permissions for all users when ``path`` is an existing file."""
    return _common.ensure_executable(path)


def parse_steamcmd_manifest(
    text: str, channel: str = "linux"
) -> list[dict[str, str]]:
    """Parse and validate the required SteamCMD package records for a known channel."""
    return _provision.parse_steamcmd_manifest(text, channel, STEAMCMD_CDNS)


def cmd_install_steamcmd(args: argparse.Namespace) -> int:
    """Repair the installed SteamCMD tree from verified Valve packages and return its status."""
    return _provision.cmd_install_steamcmd(args, _facade_api())


def patch_yapb_cfg(cfg_path: str, preserve_quota: bool = False) -> None:
    """Apply the ReZE YaPB baseline, optionally preserving the existing bot quota."""
    return _dependencies.patch_yapb_cfg(cfg_path, preserve_quota=preserve_quota)


def patch_yapb_custom_cfg(cfg_path: str) -> None:
    """Enable ReZE zombie-mode detection and unlocked think FPS in YaPB's custom config."""
    return _dependencies.patch_yapb_custom_cfg(cfg_path)


def ensure_amxx_module_enabled(modules_ini: str, module_name: str) -> None:
    """Ensure an AMXX module has exactly one active entry in ``modules.ini``."""
    return _dependencies.ensure_amxx_module_enabled(modules_ini, module_name)


def cmd_install_stack(args: argparse.Namespace) -> int:
    """Install the configured ReHLDS, game, Metamod, and optional module stack."""
    return _provision.cmd_install_stack(args, _facade_api())


def find_rar_extractor() -> tuple[str, list[str]] | None:
    """Return the preferred available archive extractor command, or ``None``."""
    return _dependencies.find_rar_extractor()


def extract_rar_archive(
    extractor: tuple[str, list[str]], archive_path: str, out_dir: str
) -> None:
    """Extract an archive, trying compatible installed fallback extractors before raising."""
    return _dependencies.extract_rar_archive(extractor, archive_path, out_dir)


def assets_already_installed(
    cstrike_dir: str, with_yapb: bool = False
) -> bool:
    """Return whether all required custom maps and core assets are installed and valid."""
    return _assets.assets_already_installed(
        cstrike_dir, with_yapb, _facade_api()
    )


def core_assets_installed(
    cstrike_dir: str, with_yapb: bool = False
) -> bool:
    """Return whether the core ZE assets and requested optional graph are valid."""
    return _assets.core_assets_installed(
        cstrike_dir, with_yapb, _facade_api()
    )


def install_assets_from_tarball(
    archive_path: str, cstrike_dir: str, with_yapb: bool = False
) -> None:
    """Install a local assets archive while filtering unavailable YaPB and AMXX trees."""
    return _assets.install_assets_from_tarball(
        archive_path, cstrike_dir, with_yapb, _facade_api()
    )


def choose_primary_mdl(candidates: list[str]) -> str:
    """Choose the primary MDL, preferring non-texture companions and conventional paths."""
    return _assets.choose_primary_mdl(candidates)


def install_player_model_from_rar(
    extractor: tuple[str, list[str]],
    archive_path: str,
    cstrike_dir: str,
    target_name: str,
) -> None:
    """Install a validated player model and its optional split texture companion."""
    return _assets.install_player_model_from_rar(
        extractor, archive_path, cstrike_dir, target_name, _facade_api()
    )


def install_claws_from_rar(
    extractor: tuple[str, list[str]], archive_path: str, cstrike_dir: str
) -> None:
    """Install one validated archive model as each required claw viewmodel."""
    return _assets.install_claws_from_rar(
        extractor, archive_path, cstrike_dir, _facade_api()
    )


def install_jp4_from_rar(
    extractor: tuple[str, list[str]], archive_path: str, cstrike_dir: str
) -> None:
    """Install the Jurassic Park 4 map archive into the Counter-Strike tree."""
    return _assets.install_jp4_from_rar(
        extractor, archive_path, cstrike_dir, _facade_api()
    )


def install_map_from_rar(
    extractor: tuple[str, list[str]], archive_path: str, cstrike_dir: str
) -> None:
    """Safely install validated map archive files into a Counter-Strike tree."""
    return _assets.install_map_from_rar(
        extractor, archive_path, cstrike_dir, _facade_api()
    )


def validate_installed_assets(cstrike_dir: str) -> None:
    """Raise ``RuntimeError`` unless every required custom asset is valid."""
    return _assets.validate_installed_assets(cstrike_dir, _facade_api())


def cmd_install_assets(args: argparse.Namespace) -> int:
    """Install custom assets using configured local, bundle, or upstream sources."""
    return _assets.cmd_install_assets(args, _facade_api())


def ez_extra_items_installed(cstrike_dir: str) -> bool:
    """Return whether all Escapers-Zone extra item assets and required plugins are valid."""
    return _ez_items.ez_extra_items_installed(cstrike_dir, _facade_api())


def install_ez_extra_items(
    cstrike_dir: str, cache_dir: str, force: bool = False
) -> None:
    """Install, compile, enable, and validate Escapers-Zone extra items."""
    return _ez_items.install_ez_extra_items(
        cstrike_dir, cache_dir, _facade_api(), force=force
    )


def cmd_install_ez_items(args: argparse.Namespace) -> int:
    """Install Escapers-Zone extra items according to CLI arguments."""
    return _ez_items.cmd_install_ez_items(args, _facade_api())


def collect_pack_files(cstrike_dir: str) -> list[str]:
    """Return safe relative custom-asset paths to include in a portable bundle."""
    return _assets.collect_pack_files(cstrike_dir, _facade_api())


def upload_gitlab_package_file(url: str, file_path: str, token: str) -> None:
    """Upload a file to GitLab's package registry using the facade's user agent."""
    return _assets.upload_gitlab_package_file(
        url, file_path, token, USER_AGENT
    )


def cmd_pack_assets(args: argparse.Namespace) -> int:
    """Create, checksum, and optionally publish the portable custom-assets bundle."""
    return _assets.cmd_pack_assets(args, _facade_api())


def detect_primary_ipv4() -> str:
    """Return the primary outbound IPv4 address, or loopback when unavailable."""
    return _config.detect_primary_ipv4()


def patch_liblist_gam(liblist_path: str) -> None:
    """Ensure ``liblist.gam`` loads Metamod on Linux and sets the edict capacity."""
    return _config.patch_liblist_gam(liblist_path)


def ensure_admin_steamid(users_ini: str, steamid: str) -> None:
    """Add a validated SteamID as a fully privileged admin if it is not present."""
    return _config.ensure_admin_steamid(users_ini, steamid, STEAMID_RE)


def write_server_cfg(
    cfg_path: str, public_ip: str, fastdl_port: int
) -> None:
    """Write a mode-0600 ReZE server configuration with a fresh RCON password."""
    return _config.write_server_cfg(cfg_path, public_ip, fastdl_port)


def cmd_configure_cstrike(args: argparse.Namespace) -> int:
    """Configure a Counter-Strike tree idempotently from the facade CLI arguments."""
    return _config.cmd_configure_cstrike(args, _facade_api())


def parse_sha256sums(text: str) -> dict[str, str]:
    """Return SHA256SUMS checksums indexed by source basename."""
    return _provision.parse_sha256sums(text)


def cmd_install_prebuilt_reze(args: argparse.Namespace) -> int:
    """Install a checksum-verified prebuilt native library matching ``VERSION``."""
    return _provision.cmd_install_prebuilt_reze(args, _facade_api())


def build_parser() -> argparse.ArgumentParser:
    """Build and return the installer CLI parser with all supported subcommands."""
    p = argparse.ArgumentParser(description="ReZE server stack & asset installer helper")
    sub = p.add_subparsers(dest="command", required=True)

    p_steam = sub.add_parser("install-steamcmd", help="Repair SteamCMD using Valve's verified HTTPS packages")
    p_steam.add_argument("--steamcmd-dir", required=True)
    p_steam.add_argument("--cache-dir", required=True)

    p_stack = sub.add_parser("install-stack", help="Install ReHLDS, ReGameDLL_CS, Metamod-R, YaPB/AMXX")
    p_stack.add_argument("--hlds-dir", required=True)
    p_stack.add_argument("--cache-dir", required=True)
    p_stack.add_argument("--no-amxx", action="store_true")
    p_stack.add_argument("--force-configs", action="store_true")
    yapb_stack = p_stack.add_mutually_exclusive_group()
    yapb_stack.add_argument("--with-yapb", dest="with_yapb", action="store_true")
    yapb_stack.add_argument("--no-yapb", dest="with_yapb", action="store_false")
    p_stack.set_defaults(with_yapb=True)

    p_assets = sub.add_parser("install-assets", help="Install custom zombie models, claws, and ze_jurassicpark4")
    p_assets.add_argument("--cstrike-dir", required=True)
    p_assets.add_argument("--cache-dir", required=True)
    p_assets.add_argument("--assets-archive", default="")
    p_assets.add_argument("--force", action="store_true")
    yapb_assets = p_assets.add_mutually_exclusive_group()
    yapb_assets.add_argument("--with-yapb", dest="with_yapb", action="store_true")
    yapb_assets.add_argument("--no-yapb", dest="with_yapb", action="store_false")
    p_assets.set_defaults(with_yapb=True)
    p_assets.add_argument("--with-ez-items", action="store_true")

    p_ez = sub.add_parser("install-ez-items", help="Install Escapers-Zone extra items (Laser Minigun + M4A1 Dark Knight)")
    p_ez.add_argument("--cstrike-dir", required=True)
    p_ez.add_argument("--cache-dir", required=True)
    p_ez.add_argument("--force", action="store_true")

    p_pack = sub.add_parser("pack-assets", help="Bundle local custom assets into a portable .tar.gz")
    p_pack.add_argument("--cstrike-dir", required=True)
    p_pack.add_argument("--output", required=True)
    p_pack.add_argument("--publish", action="store_true")

    p_cfg = sub.add_parser("configure-cstrike", help="Idempotently configure liblist.gam, plugins.ini, server.cfg, users.ini")
    p_cfg.add_argument("--repo-root", required=True)
    p_cfg.add_argument("--hlds-dir", required=True)
    p_cfg.add_argument("--no-amxx", action="store_true")
    p_cfg.add_argument("--force-configs", action="store_true")
    yapb_cfg = p_cfg.add_mutually_exclusive_group()
    yapb_cfg.add_argument("--with-yapb", dest="with_yapb", action="store_true")
    yapb_cfg.add_argument("--no-yapb", dest="with_yapb", action="store_false")
    p_cfg.set_defaults(with_yapb=True)
    p_cfg.add_argument("--admin-steamid", default="")
    p_cfg.add_argument("--public-ip", default="")
    p_cfg.add_argument("--fastdl-port", type=int, default=8080)
    p_cfg.add_argument("--lang", default="")

    p_pre = sub.add_parser("install-prebuilt-reze", help="Download SHA256-verified prebuilt reze_mm_i386.so")
    p_pre.add_argument("--repo-root", required=True)
    p_pre.add_argument("--cache-dir", required=True)

    return p


def main(argv: Iterable[str] | None = None) -> int:
    """Dispatch installer CLI arguments to a subcommand and return its integer status."""
    parser = build_parser()
    args = parser.parse_args(list(argv) if argv is not None else None)
    if args.command == "install-steamcmd":
        return cmd_install_steamcmd(args)
    if args.command == "install-stack":
        return cmd_install_stack(args)
    if args.command == "install-assets":
        return cmd_install_assets(args)
    if args.command == "install-ez-items":
        return cmd_install_ez_items(args)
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
