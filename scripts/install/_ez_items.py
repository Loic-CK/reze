"""Escapers-Zone extra item asset installation, compilation, and packing."""

from __future__ import annotations

import argparse
import os
import re
import shutil
import subprocess
import tempfile
from types import ModuleType

EZ_PACK_PATTERNS = (
    "models/zombie_escape/*",
    "models/CSO/*",
    "sound/weapons/laserminigun*",
    "sound/weapons/CSO/*",
    "sprites/laserminigun_*",
    "sprites/muzzleflash3*.spr",
    "sprites/640hud*.spr",
    "sprites/weapon_laserminigun.txt",
    "sprites/weapon_buffm4_lz.txt",
    "sprites/CSO/*",
    "addons/amxmodx/plugins/ze_extra_*.amxx",
    "addons/amxmodx/scripting/ze_extra_*.sma",
)

EZ_REQUIRED_AMXX_MODULES = (
    "fakemeta",
    "hamsandwich",
    "engine",
    "cstrike",
    "fun",
    "reapi",
    "reze_ez",
)

EZ_ASSET_TOP_DIRS = ("models", "sound", "sprites")
EZ_ASSET_EXTENSIONS = {
    "models": {".mdl", ".tga"},
    "sound": {".wav", ".mp3"},
    "sprites": {".spr", ".txt", ".tga"},
}
EZ_ADDON_EXTENSIONS = {".amxx", ".sma", ".inc"}


def ensure_amxx_plugin_enabled(plugins_ini: str, plugin_name: str) -> None:
    """Uncomment or append a plugin entry in addons/amxmodx/configs/plugins.ini."""
    if not os.path.isfile(plugins_ini):
        return
    with open(plugins_ini, "r", encoding="utf-8", errors="replace") as fh:
        lines = fh.read().splitlines()
    found_active = False
    new_lines: list[str] = []
    pat = re.compile(rf"^\s*;?\s*{re.escape(plugin_name)}(\s|$)")
    for line in lines:
        if pat.match(line):
            if not found_active:
                new_lines.append(plugin_name)
                found_active = True
            continue
        new_lines.append(line)
    if not found_active:
        new_lines.append(plugin_name)
    with open(plugins_ini, "w", encoding="utf-8") as fh:
        fh.write("\n".join(new_lines) + "\n")


def ez_extra_items_installed(cstrike_dir: str, api: ModuleType) -> bool:
    """Return True when all bundled Escapers-Zone extra item assets (and plugins if AMXX present) are valid."""
    has_amxx = os.path.isdir(os.path.join(cstrike_dir, "addons/amxmodx"))
    for spec in api.EZ_EXTRA_ITEM_ARCHIVES.values():
        for rel_mdl in spec["required_models"]:
            if not api.validate_goldsrc_mdl(os.path.join(cstrike_dir, rel_mdl)):
                return False
        if has_amxx:
            plugin_path = os.path.join(
                cstrike_dir, "addons/amxmodx/plugins", spec["plugin"]
            )
            if not os.path.isfile(plugin_path) or os.path.getsize(plugin_path) == 0:
                return False
    return True


def install_ez_rebuild_headers(
    cstrike_dir: str, cache_dir: str, api: ModuleType
) -> None:
    """Install pinned Zombie Escape Rebuild .inc headers into AMXX scripting/include."""
    inc_dir = os.path.join(cstrike_dir, "addons/amxmodx/scripting/include")
    if not os.path.isdir(os.path.join(cstrike_dir, "addons/amxmodx")):
        return
    if os.path.isfile(os.path.join(inc_dir, "ze_core.inc")) and os.path.isfile(
        os.path.join(inc_dir, "ini_file.inc")
    ):
        return

    spec = api.EZ_REBUILD_HEADERS_ARCHIVE
    arc_path = os.path.join(cache_dir, spec["filename"])
    api.log("Downloading Zombie Escape Rebuild .inc headers...")
    if not api.download_file(spec["url"], arc_path, spec["sha256"]):
        raise RuntimeError(
            f"Zombie Escape Rebuild headers archive unavailable at {spec['url']}"
        )

    with tempfile.TemporaryDirectory(prefix="reze-ez-inc-") as tmp:
        api.safe_extract_tar(arc_path, tmp)
        os.makedirs(inc_dir, exist_ok=True)
        copied = 0
        for root, dirs, files in os.walk(tmp, followlinks=False):
            for dname in dirs:
                dpath = os.path.join(root, dname)
                if os.path.islink(dpath):
                    raise RuntimeError(
                        f"Symlink rejected in EZ rebuild headers: {os.path.relpath(dpath, tmp)}"
                    )
            norm_root = root.replace("\\", "/")
            if not norm_root.endswith("/scripting/include"):
                continue
            for fname in files:
                if os.path.splitext(fname.lower())[1] != ".inc":
                    continue
                if fname != os.path.basename(fname) or "/" in fname or "\\" in fname:
                    raise RuntimeError(f"Unsafe header filename: {fname}")
                src_file = os.path.join(root, fname)
                if os.path.islink(src_file):
                    raise RuntimeError(f"Symlink rejected in EZ rebuild headers: {fname}")
                shutil.copy2(src_file, os.path.join(inc_dir, fname))
                copied += 1
        if copied == 0:
            raise RuntimeError(
                f"No .inc headers found inside {os.path.basename(arc_path)}"
            )


def compile_amxx_plugin(
    cstrike_dir: str, sma_path: str, out_amxx_path: str, api: ModuleType
) -> None:
    """Compile an AMXX .sma plugin using the installed amxxpc binary."""
    scripting_dir = os.path.join(cstrike_dir, "addons/amxmodx/scripting")
    inc_dir = os.path.join(scripting_dir, "include")
    amxxpc = os.path.join(scripting_dir, "amxxpc")
    if not (os.path.isfile(amxxpc) and os.access(amxxpc, os.X_OK)):
        amxxpc = shutil.which("amxxpc") or ""
    if not amxxpc:
        raise RuntimeError(
            f"amxxpc not found; cannot compile {os.path.basename(sma_path)}"
        )
    os.makedirs(os.path.dirname(out_amxx_path), exist_ok=True)
    env = os.environ.copy()
    amxxpc_dir = os.path.dirname(os.path.abspath(amxxpc))
    prev_ld = env.get("LD_LIBRARY_PATH", "")
    env["LD_LIBRARY_PATH"] = f"{amxxpc_dir}:{prev_ld}" if prev_ld else amxxpc_dir
    res = subprocess.run(
        [amxxpc, f"-i{inc_dir}", sma_path, f"-o{out_amxx_path}"],
        cwd=amxxpc_dir,
        env=env,
        capture_output=True,
        text=True,
        check=False,
    )
    if res.returncode != 0 or not os.path.isfile(out_amxx_path):
        raise RuntimeError(
            f"Failed to compile {os.path.basename(sma_path)} "
            f"(rc={res.returncode}):\n{res.stdout}\n{res.stderr}"
        )
    api.log(f"Compiled AMXX plugin -> {os.path.basename(out_amxx_path)}")


def _copy_asset_tree(
    src_root: str, cstrike_dir: str, has_amxx: bool, api: ModuleType
) -> None:
    for root, dirs, files in os.walk(src_root, followlinks=False):
        for dname in dirs:
            dpath = os.path.join(root, dname)
            if os.path.islink(dpath):
                raise RuntimeError(
                    f"Symlink rejected in EZ item archive: {os.path.relpath(dpath, src_root)}"
                )
        for fname in files:
            lower = fname.lower()
            if lower in ("thumbs.db", "readme.md") or lower.endswith(".ztmp"):
                continue
            src_file = os.path.join(root, fname)
            rel = os.path.relpath(src_file, src_root).replace("\\", "/")
            if os.path.islink(src_file):
                raise RuntimeError(f"Symlink rejected in EZ item archive: {rel}")
            top = rel.split("/", 1)[0]
            ext = os.path.splitext(lower)[1]
            if top == "addons":
                if not has_amxx:
                    continue
                if ext not in EZ_ADDON_EXTENSIONS:
                    raise RuntimeError(f"Disallowed file in EZ item archive: {rel}")
            elif top in EZ_ASSET_TOP_DIRS:
                if ext not in EZ_ASSET_EXTENSIONS[top]:
                    raise RuntimeError(f"Disallowed file in EZ item archive: {rel}")
            else:
                continue
            if ext == ".mdl" and not api.validate_goldsrc_mdl(src_file):
                raise RuntimeError(f"Corrupt GoldSrc .mdl in EZ item archive: {rel}")
            dest_file = api.ensure_safe_child(cstrike_dir, rel)
            os.makedirs(os.path.dirname(dest_file), exist_ok=True)
            shutil.copy2(src_file, dest_file)


def install_ez_extra_items(
    cstrike_dir: str,
    cache_dir: str,
    api: ModuleType,
    force: bool = False,
) -> None:
    """Download, extract, validate, compile, and enable Escapers-Zone extra items."""
    cstrike_dir = os.path.abspath(cstrike_dir)
    cache_dir = os.path.abspath(cache_dir)
    os.makedirs(cstrike_dir, exist_ok=True)
    os.makedirs(cache_dir, exist_ok=True)

    has_amxx = os.path.isdir(os.path.join(cstrike_dir, "addons/amxmodx"))
    if not force and ez_extra_items_installed(cstrike_dir, api):
        api.log("Escapers-Zone extra item assets already present and valid.")
        return

    # 1. Classic ZE 1.x: Laser Minigun (ZIP with models, sounds, sprites, .amxx, .sma, .inc)
    lm_spec = api.EZ_EXTRA_ITEM_ARCHIVES["ez_laser_minigun"]
    lm_arc = os.path.join(cache_dir, lm_spec["filename"])
    api.log("Installing Escapers-Zone (Legacy ZE 1.x) Laser Minigun...")
    if not api.download_file(lm_spec["url"], lm_arc, lm_spec["sha256"]):
        raise RuntimeError(
            f"Escapers-Zone Laser Minigun archive unavailable at {lm_spec['url']}"
        )
    with tempfile.TemporaryDirectory(prefix="reze-ez-lm-") as tmp:
        api.safe_extract_zip(lm_arc, tmp)
        _copy_asset_tree(tmp, cstrike_dir, has_amxx, api)

    # 2. Rebuild ZE 1.x: M4A1 Dark Knight (7z with models, sounds, sprites, .sma)
    m4_spec = api.EZ_EXTRA_ITEM_ARCHIVES["ez_m4_dark_knight"]
    m4_arc = os.path.join(cache_dir, m4_spec["filename"])
    extractor = api.find_rar_extractor()
    if extractor is None:
        raise RuntimeError(
            "No 7z/archive extractor installed; cannot extract M4A1 Dark Knight (.7z). "
            "Install p7zip-full or unar."
        )
    api.log("Installing Escapers-Zone (Rebuild 1.x) M4A1 Dark Knight...")
    if not api.download_file(m4_spec["url"], m4_arc, m4_spec["sha256"]):
        raise RuntimeError(
            f"Escapers-Zone M4A1 Dark Knight archive unavailable at {m4_spec['url']}"
        )
    with tempfile.TemporaryDirectory(prefix="reze-ez-m4-") as tmp:
        api.extract_rar_archive(extractor, m4_arc, tmp)
        _copy_asset_tree(tmp, cstrike_dir, has_amxx, api)
        if has_amxx:
            sma_src = os.path.join(tmp, m4_spec["source_sma"])
            if not os.path.isfile(sma_src):
                raise RuntimeError(
                    f"Missing {m4_spec['source_sma']} inside {m4_spec['filename']}"
                )
            scripting_dir = os.path.join(cstrike_dir, "addons/amxmodx/scripting")
            os.makedirs(scripting_dir, exist_ok=True)
            sma_dst = os.path.join(scripting_dir, m4_spec["source_sma"])
            shutil.copy2(sma_src, sma_dst)
            install_ez_rebuild_headers(cstrike_dir, cache_dir, api)
            out_amxx = os.path.join(
                cstrike_dir, "addons/amxmodx/plugins", m4_spec["plugin"]
            )
            compile_amxx_plugin(cstrike_dir, sma_dst, out_amxx, api)

    if has_amxx:
        modules_ini = os.path.join(cstrike_dir, "addons/amxmodx/configs/modules.ini")
        for mod in EZ_REQUIRED_AMXX_MODULES:
            api.ensure_amxx_module_enabled(modules_ini, mod)
        plugins_ini = os.path.join(cstrike_dir, "addons/amxmodx/configs/plugins.ini")
        ensure_amxx_plugin_enabled(plugins_ini, "reze_ez_xvars.amxx")
        for spec in api.EZ_EXTRA_ITEM_ARCHIVES.values():
            ensure_amxx_plugin_enabled(plugins_ini, spec["plugin"])

    if not ez_extra_items_installed(cstrike_dir, api):
        raise RuntimeError(
            "Escapers-Zone extra item validation failed after installation"
        )
    api.log("Escapers-Zone extra items installed and validated.")


def cmd_install_ez_items(args: argparse.Namespace, api: ModuleType) -> int:
    """Install required Escapers-Zone items and return zero on completion."""
    install_ez_extra_items(args.cstrike_dir, args.cache_dir, api, force=args.force)
    return 0
