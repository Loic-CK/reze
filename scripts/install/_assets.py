"""Custom map/model asset installation, validation, packing, and publishing."""

from __future__ import annotations

import argparse
import glob
import os
import shutil
import tarfile
import tempfile
import urllib.request
from types import ModuleType


ASSET_BUNDLE_EXTENSIONS = {
    "maps": {".bsp", ".res", ".txt"},
    "models": {".mdl", ".tga"},
    "sound": {".wav", ".mp3"},
    "sprites": {".spr", ".txt", ".tga"},
    "gfx": {".tga", ".bmp"},
    "overviews": {".bmp", ".tga", ".txt"},
}


def is_allowed_asset_bundle_path(rel: str) -> bool:
    """Return whether a bundle member is a non-executable game asset."""
    normalized = str(rel or "").replace("\\", "/")
    while normalized.startswith("./"):
        normalized = normalized[2:]
    parts = normalized.split("/")
    if (
        not normalized
        or normalized.startswith("/")
        or any(not part or part in (".", "..") or part.startswith(".") for part in parts)
    ):
        return False
    lower = normalized.lower()
    extension = os.path.splitext(lower)[1]
    if len(parts) == 1:
        # Top-level cstrike/: ONLY allow GoldSrc map texture WADs (*.wad).
        return extension == ".wad"
    top = parts[0].lower()
    if top in ASSET_BUNDLE_EXTENSIONS:
        return extension in ASSET_BUNDLE_EXTENSIONS[top]
    if lower.startswith("addons/yapb/data/graph/"):
        return len(parts) == 5 and extension == ".graph"
    if lower.startswith("addons/yapb/data/train/"):
        return len(parts) == 5 and extension in {".dat", ".json", ".txt"}
    return False


def validate_asset_bundle_members(archive_path: str) -> list[str]:
    """Reject links, devices, configs, scripts, plugins, and native binaries."""
    accepted: list[str] = []
    with tarfile.open(archive_path, "r:*") as tf:
        for member in tf.getmembers():
            rel = member.name.replace("\\", "/")
            while rel.startswith("./"):
                rel = rel[2:]
            rel = rel.rstrip("/")
            if not rel:
                continue
            if member.isdir():
                continue
            if not member.isfile() or not is_allowed_asset_bundle_path(rel):
                raise RuntimeError(f"Disallowed asset bundle member: {member.name}")
            accepted.append(rel)
    return accepted


def core_assets_installed(
    cstrike_dir: str,
    with_yapb: bool = False,
    api: ModuleType | None = None,
) -> bool:
    """Return whether the required core ZE map, models, claws, and optional graph are valid."""
    if api is None:
        raise TypeError("api is required")
    if not api.validate_goldsrc_bsp(
        os.path.join(cstrike_dir, "maps/ze_jurassicpark4.bsp")
    ):
        return False
    graph = os.path.join(
        cstrike_dir, "addons/yapb/data/graph/ze_jurassicpark4.graph"
    )
    if with_yapb and (not os.path.isfile(graph) or os.path.getsize(graph) == 0):
        return False
    for model_name in api.REQUIRED_ZOMBIE_MODELS:
        mdl = os.path.join(
            cstrike_dir, f"models/player/{model_name}/{model_name}.mdl"
        )
        if not api.validate_goldsrc_mdl(mdl):
            return False
    return all(
        api.validate_goldsrc_mdl(os.path.join(cstrike_dir, rel_claw))
        for rel_claw in api.REQUIRED_CLAW_MODELS
    )


def assets_already_installed(
    cstrike_dir: str,
    with_yapb: bool = False,
    api: ModuleType | None = None,
) -> bool:
    """Return whether every required map and core custom asset is installed and valid."""
    if api is None:
        raise TypeError("api is required")
    if not api.core_assets_installed(cstrike_dir, with_yapb):
        return False
    for map_name in api.REQUIRED_MAPS:
        if not api.validate_goldsrc_bsp(
            os.path.join(cstrike_dir, f"maps/{map_name}.bsp")
        ):
            return False
    return True


def install_assets_from_tarball(
    archive_path: str,
    cstrike_dir: str,
    with_yapb: bool = False,
    api: ModuleType | None = None,
) -> None:
    """Safely install a local asset bundle, filtering unavailable optional subsystems."""
    if api is None:
        raise TypeError("api is required")
    validate_asset_bundle_members(archive_path)
    api.log(f"Extracting custom assets bundle {os.path.basename(archive_path)}...")
    api.safe_extract_tar(
        archive_path,
        cstrike_dir,
        skip_fn=lambda rel: (
            rel.lower().endswith(".ztmp")
            or os.path.basename(rel).lower() == "thumbs.db"
            or (not with_yapb and rel.startswith("addons/yapb/"))
            or not is_allowed_asset_bundle_path(rel)
        ),
    )


def choose_primary_mdl(candidates: list[str]) -> str:
    """Pick primary player/weapon MDL, skipping split *T.mdl texture companions."""
    non_t = [
        path
        for path in candidates
        if not os.path.basename(path).lower().endswith("t.mdl")
    ]
    pool = non_t if non_t else candidates
    pool.sort(
        key=lambda path: (
            0 if "models/" in path.replace("\\", "/") else 1,
            len(path),
            path,
        )
    )
    return pool[0]


def install_player_model_from_rar(
    extractor: tuple[str, list[str]],
    archive_path: str,
    cstrike_dir: str,
    target_name: str,
    api: ModuleType | None = None,
) -> None:
    """Extract, validate, rename, and install one player model plus its split texture model."""
    if api is None:
        raise TypeError("api is required")
    with tempfile.TemporaryDirectory(prefix=f"reze-{target_name}-") as tmp:
        api.extract_rar_archive(extractor, archive_path, tmp)
        mdls = sorted(glob.glob(os.path.join(tmp, "**", "*.mdl"), recursive=True))
        valid_mdls = [model for model in mdls if api.validate_goldsrc_mdl(model)]
        if not valid_mdls:
            raise RuntimeError(
                f"No valid GoldSrc .mdl found in {os.path.basename(archive_path)}"
            )
        main_src = api.choose_primary_mdl(valid_mdls)
        dest_dir = os.path.join(cstrike_dir, "models/player", target_name)
        os.makedirs(dest_dir, exist_ok=True)
        dest_main = os.path.join(dest_dir, f"{target_name}.mdl")
        shutil.copy2(main_src, dest_main)
        api.patch_mdl_header_name(dest_main, f"{target_name}.mdl")

        stem = os.path.splitext(os.path.basename(main_src))[0].lower()
        src_dir = os.path.dirname(main_src)
        for entry in os.listdir(src_dir):
            if entry.lower() in (f"{stem}t.mdl",):
                comp_src = os.path.join(src_dir, entry)
                if api.validate_goldsrc_mdl(comp_src):
                    dest_comp = os.path.join(dest_dir, f"{target_name}T.mdl")
                    shutil.copy2(comp_src, dest_comp)
                    api.patch_mdl_header_name(
                        dest_comp, f"{target_name}T.mdl"
                    )
                break


def install_claws_from_rar(
    extractor: tuple[str, list[str]],
    archive_path: str,
    cstrike_dir: str,
    api: ModuleType | None = None,
) -> None:
    """Install a validated RAR model as each required claw viewmodel variant."""
    if api is None:
        raise TypeError("api is required")
    with tempfile.TemporaryDirectory(prefix="reze-claw-") as tmp:
        api.extract_rar_archive(extractor, archive_path, tmp)
        mdls = sorted(glob.glob(os.path.join(tmp, "**", "*.mdl"), recursive=True))
        valid_mdls = [model for model in mdls if api.validate_goldsrc_mdl(model)]
        if not valid_mdls:
            raise RuntimeError(
                "No valid GoldSrc viewmodel .mdl found in "
                f"{os.path.basename(archive_path)}"
            )
        main_src = api.choose_primary_mdl(valid_mdls)
        out_dir = os.path.join(cstrike_dir, "models/reze")
        os.makedirs(out_dir, exist_ok=True)
        for rel_claw in api.REQUIRED_CLAW_MODELS:
            dest_claw = os.path.join(cstrike_dir, rel_claw)
            shutil.copy2(main_src, dest_claw)
            api.patch_mdl_header_name(dest_claw, rel_claw)


def install_map_from_rar(
    extractor: tuple[str, list[str]],
    archive_path: str,
    cstrike_dir: str,
    api: ModuleType | None = None,
) -> None:
    """Extract and safely install all files from a map RAR, rejecting invalid GoldSrc assets."""
    if api is None:
        raise TypeError("api is required")
    with tempfile.TemporaryDirectory(prefix="reze-map-") as tmp:
        api.extract_rar_archive(extractor, archive_path, tmp)
        src_root = os.path.join(tmp, "cstrike")
        if not os.path.isdir(src_root):
            roots = sorted(
                path
                for path in glob.glob(os.path.join(tmp, "**", "cstrike"), recursive=True)
                if os.path.isdir(path)
            )
            src_root = roots[0] if roots else tmp
        for root, dirs, files in os.walk(src_root, followlinks=False):
            for dname in dirs:
                dpath = os.path.join(root, dname)
                if os.path.islink(dpath):
                    raise RuntimeError(
                        "Symlink rejected in map archive: "
                        f"{os.path.relpath(dpath, src_root)}"
                    )
            for fname in files:
                lower = fname.lower()
                if lower == "thumbs.db" or lower.endswith(".ztmp"):
                    continue
                src_file = os.path.join(root, fname)
                rel = os.path.relpath(src_file, src_root)
                rel_norm = rel.replace("\\", "/")
                if os.path.islink(src_file):
                    raise RuntimeError(f"Symlink rejected in map archive: {rel_norm}")
                if not is_allowed_asset_bundle_path(rel_norm):
                    raise RuntimeError(
                        f"Disallowed file in map archive: {rel_norm}"
                    )
                if lower.endswith(".mdl") and not api.validate_goldsrc_mdl(src_file):
                    raise RuntimeError(
                        "Corrupt MDL extracted from map archive: "
                        f"{rel_norm}"
                    )
                if lower.endswith(".bsp") and not api.validate_goldsrc_bsp(src_file):
                    raise RuntimeError(
                        "Corrupt BSP extracted from map archive: "
                        f"{rel_norm}"
                    )
                dest_file = api.ensure_safe_child(cstrike_dir, rel_norm)
                os.makedirs(os.path.dirname(dest_file), exist_ok=True)
                shutil.copy2(src_file, dest_file)


def install_jp4_from_rar(
    extractor: tuple[str, list[str]],
    archive_path: str,
    cstrike_dir: str,
    api: ModuleType | None = None,
) -> None:
    """Install the Jurassic Park 4 map archive through the generic map installer."""
    install_map_from_rar(extractor, archive_path, cstrike_dir, api)


def validate_installed_assets(
    cstrike_dir: str, api: ModuleType | None = None
) -> None:
    """Raise ``RuntimeError`` if any required map, player model, or claw is invalid or missing."""
    if api is None:
        raise TypeError("api is required")
    for map_name in api.REQUIRED_MAPS:
        bsp = os.path.join(cstrike_dir, f"maps/{map_name}.bsp")
        if not api.validate_goldsrc_bsp(bsp):
            raise RuntimeError(f"Invalid or missing {map_name}.bsp at {bsp}")
    for model_name in api.REQUIRED_ZOMBIE_MODELS:
        mdl = os.path.join(
            cstrike_dir, f"models/player/{model_name}/{model_name}.mdl"
        )
        if not api.validate_goldsrc_mdl(mdl):
            raise RuntimeError(f"Invalid or missing player model: {mdl}")
    for rel_claw in api.REQUIRED_CLAW_MODELS:
        claw = os.path.join(cstrike_dir, rel_claw)
        if not api.validate_goldsrc_mdl(claw):
            raise RuntimeError(f"Invalid or missing claw viewmodel: {claw}")


def cmd_install_assets(args: argparse.Namespace, api: ModuleType) -> int:
    """Install required custom assets with bundle and mirror fallbacks, returning zero on completion."""
    cstrike_dir = os.path.abspath(args.cstrike_dir)
    cache_dir = os.path.abspath(args.cache_dir)
    os.makedirs(cstrike_dir, exist_ok=True)
    os.makedirs(cache_dir, exist_ok=True)

    def ensure_optional_graph() -> None:
        if not args.with_yapb:
            return
        graph_dest = os.path.join(
            cstrike_dir,
            "addons/yapb/data/graph/ze_jurassicpark4.graph",
        )
        if (
            args.force
            or not os.path.isfile(graph_dest)
            or os.path.getsize(graph_dest) == 0
        ):
            api.log("Downloading YaPB graph for ze_jurassicpark4...")
            if not api.download_file(
                api.JP4_GRAPH_ARTIFACT["url"],
                graph_dest,
                api.JP4_GRAPH_ARTIFACT["sha256"],
            ):
                raise RuntimeError(
                    f"YaPB graph is unavailable at {api.JP4_GRAPH_ARTIFACT['url']}"
                )

    def ensure_ez_items() -> None:
        amxx_compiler = os.path.join(
            cstrike_dir,
            "addons/amxmodx/scripting/amxxpc",
        )
        if getattr(args, "with_ez_items", False) or os.path.isfile(
            amxx_compiler
        ):
            api.install_ez_extra_items(cstrike_dir, cache_dir, force=args.force)

    if not args.force and api.assets_already_installed(cstrike_dir):
        ensure_optional_graph()
        ensure_ez_items()
        api.log(
            "Custom zombie models, claw viewmodels, and ZE maps "
            "already present and valid."
        )
        return 0

    if args.assets_archive:
        arc = os.path.abspath(args.assets_archive)
        if not os.path.isfile(arc):
            raise RuntimeError(f"Assets archive not found: {arc}")
        api.install_assets_from_tarball(arc, cstrike_dir, args.with_yapb)
        if not api.core_assets_installed(cstrike_dir, args.with_yapb):
            raise RuntimeError(
                f"Assets archive does not contain valid core ReZE assets: {arc}"
            )
        ensure_optional_graph()
        if api.assets_already_installed(cstrike_dir, args.with_yapb):
            ensure_ez_items()
            api.log("Installed custom assets from local archive.")
            return 0
        api.log(
            "Installed core assets from local archive; downloading missing ZE maps."
        )

    assets_url = os.environ.get(
        "REZE_ASSETS_URL", api.DEFAULT_ASSETS_URL
    ).strip()
    explicit_assets_sha = os.environ.get("REZE_ASSETS_SHA256", "").strip()
    assets_sha = explicit_assets_sha
    if assets_url == api.DEFAULT_ASSETS_URL and not assets_sha:
        assets_sha = api.DEFAULT_ASSETS_SHA256
    if assets_url and not args.assets_archive and not assets_sha:
        raise RuntimeError(
            "REZE_ASSETS_SHA256 is required when REZE_ASSETS_URL overrides "
            "the pinned default bundle"
        )
    if not args.assets_archive and assets_url:
        bundle_cache = os.path.join(
            cache_dir, os.path.basename(assets_url) or "reze-assets.tar.gz"
        )
        try:
            if api.download_file(
                assets_url,
                bundle_cache,
                expected_sha256=assets_sha,
                retries=2,
                timeout=30,
            ):
                api.install_assets_from_tarball(
                    bundle_cache, cstrike_dir, args.with_yapb
                )
                api.validate_installed_assets(cstrike_dir)
                ensure_optional_graph()
                ensure_ez_items()
                api.log("Installed custom assets from ReZE package bundle.")
                return 0
            api.log(
                "Pre-packed ReZE assets bundle not published yet (HTTP 404); "
                "falling back to upstream mirrors."
            )
        except Exception as exc:  # noqa: BLE001
            if explicit_assets_sha and "SHA-256 mismatch" in str(exc):
                raise
            api.warn(
                f"Assets bundle unavailable ({exc}); "
                "falling back to upstream mirrors."
            )

    ensure_optional_graph()

    extractor = api.find_rar_extractor()
    if extractor is None:
        message = (
            "No RAR extractor (7z, bsdtar, unrar, or unar) installed; skipping "
            "GameBanana map/model downloads. Install 'p7zip-full' or "
            "'libarchive-tools', or pass --assets-archive <bundle.tar.gz>. Server will "
            "still start using stock CS models / de_dust2 fallback."
        )
        if args.assets_archive:
            raise RuntimeError(
                f"{message} The supplied archive is missing required ZE maps."
            )
        api.warn(message)
        return 0

    if not api.core_assets_installed(cstrike_dir, args.with_yapb):
        api.log(
            "Downloading custom zombie models and core ZE map "
            f"(extractor={extractor[0]})..."
        )
        jp4_spec = api.UPSTREAM_ASSET_ARCHIVES["jp4"]
        jp4_arc = os.path.join(cache_dir, jp4_spec["filename"])
        if not api.download_file(jp4_spec["url"], jp4_arc, jp4_spec["sha256"]):
            raise RuntimeError(
                f"Core map ze_jurassicpark4 archive unavailable at {jp4_spec['url']}"
            )
        api.install_map_from_rar(extractor, jp4_arc, cstrike_dir)

    for map_name in api.REQUIRED_MAPS:
        if map_name == "ze_jurassicpark4":
            continue
        if api.validate_goldsrc_bsp(
            os.path.join(cstrike_dir, f"maps/{map_name}.bsp")
        ):
            continue
        spec = api.UPSTREAM_ASSET_ARCHIVES[map_name]
        map_arc = os.path.join(cache_dir, spec["filename"])
        api.log(f"Downloading custom map {map_name}...")
        if not api.download_file(spec["url"], map_arc, spec["sha256"]):
            raise RuntimeError(f"Custom map {map_name} archive unavailable at {spec['url']}")
        api.install_map_from_rar(extractor, map_arc, cstrike_dir)

    if not api.core_assets_installed(cstrike_dir, args.with_yapb):
        for key in api.REQUIRED_ZOMBIE_MODELS:
            spec = api.UPSTREAM_ASSET_ARCHIVES[key]
            arc = os.path.join(cache_dir, spec["filename"])
            if not api.download_file(spec["url"], arc, spec["sha256"]):
                raise RuntimeError(f"Player model {key} archive unavailable at {spec['url']}")
            api.install_player_model_from_rar(
                extractor, arc, cstrike_dir, spec["player_model"]
            )

        claw_spec = api.UPSTREAM_ASSET_ARCHIVES["v_claw"]
        claw_arc = os.path.join(cache_dir, claw_spec["filename"])
        if not api.download_file(claw_spec["url"], claw_arc, claw_spec["sha256"]):
            raise RuntimeError(f"Claw viewmodel archive unavailable at {claw_spec['url']}")
        api.install_claws_from_rar(extractor, claw_arc, cstrike_dir)

    api.validate_installed_assets(cstrike_dir)
    ensure_ez_items()
    api.log("Custom models and ZE maps installed and validated.")
    return 0


def collect_pack_files(
    cstrike_dir: str, api: ModuleType | None = None
) -> list[str]:
    """Collect relative cstrike/ paths for custom ZE models, maps, sounds, and graphs."""
    if api is None:
        raise TypeError("api is required")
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
        *api.EZ_PACK_PATTERNS,
    ]
    for pattern in patterns:
        for abs_path in glob.glob(os.path.join(cstrike_dir, pattern)):
            if os.path.isfile(abs_path):
                rels.add(
                    os.path.relpath(abs_path, cstrike_dir).replace("\\", "/")
                )

    for res_path in glob.glob(os.path.join(cstrike_dir, "maps/ze_*.res")):
        with open(
            res_path, "r", encoding="utf-8", errors="replace"
        ) as fh:
            for raw in fh:
                line = raw.strip()
                if not line or line.startswith("//"):
                    continue
                rel = line.replace("\\", "/").lstrip("/")
                if os.path.basename(rel).lower() in api.STOCK_WADS:
                    continue
                try:
                    candidate = api.ensure_safe_child(cstrike_dir, rel)
                except ValueError:
                    continue
                if os.path.isfile(candidate):
                    rels.add(rel)

    return [
        rel
        for rel in sorted(rels)
        if not rel.lower().endswith(".ztmp")
        and os.path.basename(rel).lower() != "thumbs.db"
        and is_allowed_asset_bundle_path(rel)
    ]


def upload_gitlab_package_file(
    url: str, file_path: str, token: str, user_agent: str
) -> None:
    """Upload one file to a GitLab package URL, raising on a non-success HTTP status."""
    with open(file_path, "rb") as fh:
        data = fh.read()
    req = urllib.request.Request(
        url,
        data=data,
        method="PUT",
        headers={
            "PRIVATE-TOKEN": token,
            "User-Agent": user_agent,
            "Content-Type": "application/octet-stream",
        },
    )
    with urllib.request.urlopen(req, timeout=120) as resp:
        if resp.status not in (200, 201):
            raise RuntimeError(f"Upload failed with HTTP {resp.status} for {url}")


def cmd_pack_assets(args: argparse.Namespace, api: ModuleType) -> int:
    """Pack installed custom assets, write their checksum, and optionally publish both files."""
    cstrike_dir = os.path.abspath(args.cstrike_dir)
    out_path = os.path.abspath(args.output)
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    rel_files = api.collect_pack_files(cstrike_dir)
    if not rel_files:
        raise RuntimeError(f"No custom ZE assets found under {cstrike_dir}")

    with tarfile.open(out_path, "w:gz") as tf:
        for rel in rel_files:
            tf.add(os.path.join(cstrike_dir, rel), arcname=rel)

    digest = api.sha256_file(out_path)
    sha_path = out_path + ".sha256"
    with open(sha_path, "w", encoding="utf-8") as fh:
        fh.write(f"{digest}  {os.path.basename(out_path)}\n")

    api.log(f"Packed {len(rel_files)} custom asset file(s) -> {out_path}")
    api.log(f"SHA256: {digest} (wrote {sha_path})")

    if args.publish:
        pkg_base = os.environ.get(
            "REZE_ASSETS_PACKAGE_URL", api.DEFAULT_ASSETS_PACKAGE_BASE
        ).rstrip("/")
        token = os.environ.get("GITLAB_TOKEN", "").strip()
        tar_url = f"{pkg_base}/{os.path.basename(out_path)}"
        sha_url = f"{pkg_base}/{os.path.basename(sha_path)}"
        if token:
            api.log(
                f"Publishing {os.path.basename(out_path)} to GitLab "
                "Generic Package Registry..."
            )
            api.upload_gitlab_package_file(tar_url, out_path, token)
            api.upload_gitlab_package_file(sha_url, sha_path, token)
            api.log(f"Published: {tar_url}")
        else:
            print(
                f"GITLAB_TOKEN is not set. Publish manually with:\n"
                f'  curl --fail --header "PRIVATE-TOKEN: $GITLAB_TOKEN" '
                f'--upload-file "{out_path}" "{tar_url}" && \\\n'
                f'  curl --fail --header "PRIVATE-TOKEN: $GITLAB_TOKEN" '
                f'--upload-file "{sha_path}" "{sha_url}"'
            )
    return 0
