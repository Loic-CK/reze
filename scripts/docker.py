#!/usr/bin/env python3
"""Isolated Linux/i386 build and HLDS validation; never mounts the host runtime."""

from __future__ import annotations

import argparse
import hashlib
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tarfile


ROOT = Path(__file__).resolve().parent.parent
DEFAULT_IMAGE = "reze-dev:bullseye"
DEFAULT_SCENARIOS = (
    "tests/reze_native_standalone.scenario",
    "tests/reze_native_jurassicpark4.scenario",
    "tests/reze_native_phase_a.scenario",
)
SOURCE_DIRS = {"native", "configs", "scripts", "tests", "docs", ".githooks"}
SOURCE_FILES = {"VERSION", "AGENTS.md", "README.md", "start.sh", "update.sh", ".gitlab-ci.yml",
                ".gitignore", "LICENSE", "CHANGELOG.md"}


def default_volume(root: Path) -> str:
    return "reze-dev-" + hashlib.sha256(os.fsencode(root.resolve())).hexdigest()[:12]


def source_paths(root: Path, include_untracked: bool) -> list[str]:
    command = ["git", "-C", str(root), "ls-files", "-z", "--cached"]
    if include_untracked:
        command += ["--others", "--exclude-standard"]
    output = subprocess.check_output(command)
    paths = []
    for raw in sorted(set(output.split(b"\0")) - {b""}):
        name = os.fsdecode(raw)
        path = Path(name)
        if path.is_absolute() or ".." in path.parts:
            raise ValueError(f"Unsafe source path: {name}")
        if path.parts[0] not in SOURCE_DIRS and name not in SOURCE_FILES:
            continue
        full = root / path
        if not full.exists():
            continue  # Include working-tree deletions in the next snapshot.
        if full.is_symlink() or root.resolve() not in full.resolve().parents:
            raise ValueError(f"Source symlinks are not supported: {name}")
        if full.is_file():
            paths.append(name)
    return paths


def write_snapshot(root: Path, output, include_untracked: bool, assets_archive: str = "") -> None:
    paths = source_paths(root, include_untracked)
    required = {"VERSION", "scripts/deploy.sh", "scripts/install.sh"}
    if not required.issubset(paths):
        raise ValueError("Missing tracked ReZE sources. Run from a ReZE Git checkout.")
    with tarfile.open(fileobj=output, mode="w|") as archive:
        for name in paths:
            archive.add(root / name, arcname=f"source/{name}", recursive=False)
        if assets_archive:
            asset = Path(assets_archive).expanduser().resolve(strict=True)
            if not asset.is_file():
                raise ValueError("--assets-archive must identify a regular file")
            archive.add(asset, arcname="input/assets.tar.gz", recursive=False)


def require_docker() -> None:
    if shutil.which("docker") is None:
        raise RuntimeError("Docker CLI not found. Install Docker Desktop (macOS) or Docker Engine (Linux).")
    result = subprocess.run(["docker", "info", "--format", "{{.ServerVersion}}"],
                            capture_output=True, text=True, timeout=30, check=False)
    if result.returncode:
        raise RuntimeError("Docker daemon is unavailable. Start Docker Desktop/Engine and check "
                           f"your Docker context.\n{result.stderr.strip()}")


def run_arguments(args: argparse.Namespace, action: str, extra: list[str]) -> list[str]:
    return [
        "docker", "run", "--rm", "--init", "-i", "--platform", "linux/amd64",
        "--name", f"{args.volume}-runner",
        "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
        "--mount", f"type=volume,source={args.volume},target=/workspace",
        "--env", f"REZE_BUILD_JOBS={args.jobs}",
        args.image, action, *extra,
    ]


def parser() -> argparse.ArgumentParser:
    result = argparse.ArgumentParser(
        description="Build/test ReZE in Linux amd64 with i386 support, without host runtime mounts.",
        epilog="Source snapshots use current contents of Git-indexed files; stage new sources or "
               "opt into --include-untracked. No ports are published. Commands sharing a volume "
               "cannot run concurrently. Downloads, builds and logs persist in that volume.",
    )
    result.add_argument("--image", default=DEFAULT_IMAGE)
    result.add_argument("--volume", default=default_volume(ROOT))
    result.add_argument("--jobs", type=int, default=2, help="native build parallelism (default: 2)")
    result.add_argument("--include-untracked", action="store_true",
                        help="also snapshot nonignored files under the source directories")
    commands = result.add_subparsers(dest="command", required=True)
    commands.add_parser("image", help="build the pinned Linux development image")
    commands.add_parser("doctor", help="verify the image can compile and execute i386 code")
    commands.add_parser("build", help="fetch pinned SDKs and build the current native sources")
    commands.add_parser("check", help="run GitOps checks without a native rebuild")
    for name in ("provision", "verify"):
        command = commands.add_parser(
            name, help="install isolated HLDS/assets" if name == "provision"
            else "provision, rebuild/deploy, check and run all three required scenarios")
        command.add_argument("--assets-archive", default="", help="copy a local custom-assets bundle")
        command.add_argument("--with-yapb", action="store_true")
        if name == "provision":
            command.add_argument("--no-amxx", action="store_true")
            command.add_argument("--no-models", action="store_true")
        command.add_argument("--force-configs", action="store_true",
                             help="replace configs in the isolated volume only")
        command.add_argument("--update-hlds", action="store_true")
    test = commands.add_parser("test", help="rebuild/deploy and run scenarios (all three by default)")
    test.add_argument("scenarios", nargs="*", default=list(DEFAULT_SCENARIOS))
    return result


def main(argv: list[str] | None = None) -> int:
    args = parser().parse_args(argv)
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]*", args.volume):
        raise ValueError("--volume must be a Docker named volume, not a host path")
    if args.jobs < 1:
        raise ValueError("--jobs must be positive")
    if not args.image or args.image.startswith("-"):
        raise ValueError("--image must be a Docker image reference")
    extra = []
    if args.command in ("provision", "verify"):
        for name in ("with_yapb", "no_amxx", "no_models", "force_configs", "update_hlds"):
            if getattr(args, name, False):
                extra.append("--" + name.replace("_", "-"))
        if args.assets_archive:
            extra += ["--assets-archive", "/workspace/input/assets.tar.gz"]
    elif args.command == "test":
        extra = args.scenarios or list(DEFAULT_SCENARIOS)
        for scenario in extra:
            path = Path(scenario)
            if (not path.parts or path.is_absolute() or ".." in path.parts or path.parts[0] != "tests"
                    or path.suffix != ".scenario" or not (ROOT / path).is_file()):
                raise ValueError(f"Expected an existing tests/*.scenario path, got: {scenario}")
    require_docker()
    if args.command == "image":
        return subprocess.call(["docker", "build", "--quiet", "--platform", "linux/amd64", "--tag",
                                args.image, str(ROOT / "scripts/docker")])
    image = subprocess.run(["docker", "image", "inspect", args.image], capture_output=True, check=False)
    if image.returncode:
        raise RuntimeError(f"Image {args.image!r} is missing. Run ./scripts/docker.sh image first.")
    print(f"[docker] image={args.image} volume={args.volume} platform=linux/amd64; no published ports",
          flush=True)
    with subprocess.Popen(run_arguments(args, args.command, extra), stdin=subprocess.PIPE) as process:
        try:
            if args.command != "doctor":
                write_snapshot(ROOT, process.stdin, args.include_untracked,
                               getattr(args, "assets_archive", ""))
        finally:
            process.stdin.close()
        returncode = process.wait()
    if returncode:
        print(f"[docker] Failed; retained state/logs in volume {args.volume}. If its runner is "
              "already active, wait for it rather than starting a concurrent run.", file=sys.stderr)
    return returncode


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as exc:
        print(f"[docker] ERROR: {exc}", file=sys.stderr)
        sys.exit(1)
