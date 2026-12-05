#!/usr/bin/env python3
"""Build, test, and run ReZE without mounting the host checkout or runtime."""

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
import time
from urllib.parse import urlparse


ROOT = Path(__file__).resolve().parent.parent
DEFAULT_IMAGE = "reze-dev:bullseye"
DEFAULT_SERVER_IMAGE = "reze-server:bullseye"
DEFAULT_CROSS_IMAGE = "reze-cross:bullseye"
DEFAULT_SCENARIOS = (
    "tests/reze_native_standalone.scenario",
    "tests/reze_native_jurassicpark4.scenario",
    "tests/reze_native_phase_a.scenario",
)
SOURCE_DIRS = {"native", "configs", "scripts", "tests", "docs", ".githooks"}
SOURCE_FILES = {"VERSION", "AGENTS.md", "README.md", "start.sh", "update.sh", ".gitlab-ci.yml",
                "cloudbuild.yaml", "cloudbuild.release.yaml", "cloudbuild.ci-builder.yaml",
                ".gitignore", "LICENSE", "CHANGELOG.md"}


def default_volume(root: Path) -> str:
    """Return the stable Docker volume name derived from the repository path."""
    return "reze-dev-" + hashlib.sha256(os.fsencode(root.resolve())).hexdigest()[:12]


def source_paths(root: Path, include_untracked: bool) -> list[str]:
    """Return safe tracked source paths, optionally including nonignored untracked files."""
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
            continue
        if full.is_symlink() or root.resolve() not in full.resolve().parents:
            raise ValueError(f"Source symlinks are not supported: {name}")
        if full.is_file():
            paths.append(name)
    return paths


def write_snapshot(root: Path, output, include_untracked: bool, assets_archive: str = "") -> None:
    """Stream a source snapshot tar to ``output``, rejecting unsafe or missing inputs."""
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
    """Raise ``RuntimeError`` unless the Docker CLI and daemon are available."""
    if shutil.which("docker") is None:
        raise RuntimeError("Docker CLI not found. Install Docker Desktop (macOS) or Docker Engine (Linux).")
    result = subprocess.run(["docker", "info", "--format", "{{.ServerVersion}}"],
                            capture_output=True, text=True, timeout=30, check=False)
    if result.returncode:
        raise RuntimeError("Docker daemon is unavailable. Start Docker Desktop/Engine and check "
                           f"your Docker context.\n{result.stderr.strip()}")


def docker_platform() -> tuple[str, str]:
    """Return the supported runtime platform and Docker target for a native x86_64 engine."""
    result = subprocess.run(["docker", "info", "--format", "{{.OSType}}/{{.Architecture}}"],
                            capture_output=True, text=True, timeout=30, check=False)
    value = result.stdout.strip().lower()
    if result.returncode or not value.startswith("linux/"):
        raise RuntimeError("The Docker daemon is unavailable or is not a Linux container engine.")
    arch = value.removeprefix("linux/")
    if arch in {"x86_64", "amd64"}:
        return "linux/amd64", "server-amd64"
    raise RuntimeError(
        f"Unsupported Docker architecture {arch!r}. ReHLDS's Steam i386 filesystem module "
        "is not reliable under ARM emulation. Select a native Linux x86_64 Docker context."
    )


def run_arguments(args: argparse.Namespace, action: str, extra: list[str],
                  platform: str = "linux/amd64", image: str = "", volume: str = "") -> list[str]:
    """Build a hardened ``docker run`` command for an isolated helper container."""
    selected_image = image or args.image
    selected_volume = volume or args.volume
    command = [
        "docker", "run", "--rm", "--init", "-i", "--platform", platform,
        "--name", f"{selected_volume}-runner",
        "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
        "--mount", f"type=volume,source={selected_volume},target=/workspace",
        "--env", f"REZE_BUILD_JOBS={args.jobs}",
    ]
    if args.watchdog_scale:
        command += [
            "--env", f"REZE_JS_WATCHDOG_SCALE={args.watchdog_scale}",
            "--env", "REZE_TASKSET_CPUS=0",
        ]
    command += [selected_image, action, *extra]
    return command


def server_container_name(volume: str) -> str:
    """Return the persistent server container name for ``volume``."""
    return f"{volume}-server"


def container_running(name: str) -> tuple[bool, bool]:
    """Return whether a container exists and whether it is currently running."""
    result = subprocess.run(
        ["docker", "inspect", "--format", "{{.State.Running}}", name],
        capture_output=True, text=True, timeout=30, check=False,
    )
    if result.returncode:
        return False, False
    return True, result.stdout.strip() == "true"


def runtime_arguments(args: argparse.Namespace, platform: str) -> list[str]:
    """Build the Docker command for the persistent isolated server container."""
    command = [
        "docker", "run", "--detach", "--init", "--platform", platform,
        "--name", server_container_name(args.volume), "--restart", "unless-stopped",
        "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
        "--mount", f"type=volume,source={args.volume},target=/workspace",
        "--publish", f"{args.game_port}:{args.game_port}/udp",
        "--publish", f"{args.game_port}:{args.game_port}/tcp",
        "--env", f"MAP={args.map}", "--env", f"PORT={args.game_port}",
        "--env", f"MAXPLAYERS={args.maxplayers}", "--env", f"TICRATE={args.ticrate}",
        "--env", f"FASTDL={'1' if args.fastdl_url else '0'}",
    ]
    if args.watchdog_scale:
        command += [
            "--env", f"REZE_JS_WATCHDOG_SCALE={args.watchdog_scale}",
            "--env", "REZE_TASKSET_CPUS=0",
        ]
    if args.fastdl_url:
        parsed_fastdl_url = urlparse(args.fastdl_url)
        public_origin = (
            f"{parsed_fastdl_url.scheme}://{parsed_fastdl_url.netloc}"
            if parsed_fastdl_url.scheme == "https"
            else ""
        )
        command += [
            "--publish", f"{args.fastdl_port}:{args.fastdl_port}/tcp",
            "--env", f"FASTDL_PORT={args.fastdl_port}",
            "--env", f"FASTDL_URL={args.fastdl_url}",
            "--env", "FASTDL_BIND=0.0.0.0",
        ]
        if public_origin:
            command += [
                "--env", f"FASTDL_PUBLIC_URL={public_origin}",
            ]
    command.append(args.runtime_image)
    return command


def parser() -> argparse.ArgumentParser:
    """Return the command-line parser for isolated build and runtime operations."""
    result = argparse.ArgumentParser(
        description="Build, test, and run ReZE in isolated Linux containers.",
        epilog="Development and the persistent server use linux/amd64. ReHLDS runs natively "
               "on x86_64 Docker engines; ARM emulation is rejected because Steam's i386 "
               "filesystem module is not stable there. Source snapshots never mount the host "
               "checkout; state and logs persist in a named Docker volume.",
    )
    result.add_argument("--image", default=DEFAULT_IMAGE)
    result.add_argument("--runtime-image", default=DEFAULT_SERVER_IMAGE)
    result.add_argument("--cross-image", default=DEFAULT_CROSS_IMAGE)
    result.add_argument("--volume", default=default_volume(ROOT))
    result.add_argument("--jobs", type=int, default=2, help="native build parallelism (default: 2)")
    result.add_argument("--watchdog-scale", type=int, default=0,
                        help="development-only JS watchdog multiplier (1..16; default: 1)")
    result.add_argument("--include-untracked", action="store_true",
                        help="also snapshot nonignored files under the source directories")
    commands = result.add_subparsers(dest="command", required=True)
    commands.add_parser("volume", help="print the current development volume name")
    commands.add_parser("image", help="build development and host-compatible server images")
    commands.add_parser("cross-image", help="build the ARM64-native i386 cross-compiler image")
    commands.add_parser("doctor", help="verify the development image can execute i386 code")
    commands.add_parser("build", help="fetch pinned SDKs and build the current native sources")
    commands.add_parser("cross-build", help="cross-compile ReZE natively in an ARM64 container")
    commands.add_parser("check", help="run GitOps checks without a native rebuild")
    commands.add_parser("deploy", help="refresh source and deploy a verified cross-built artifact")
    for name in ("prepare", "provision", "verify"):
        command = commands.add_parser(name, help=(
            "prepare the persistent server state (internal; prefer 'server')" if name == "prepare"
            else "install isolated HLDS/assets" if name == "provision"
            else "provision, rebuild/deploy, check and run all required scenarios"))
        command.add_argument("--assets-archive", default="", help="copy a local custom-assets bundle")
        command.add_argument("--with-yapb", action="store_true")
        if name in {"provision"}:
            command.add_argument("--no-amxx", action="store_true")
            command.add_argument("--no-models", action="store_true")
        command.add_argument("--force-configs", action="store_true")
        command.add_argument("--update-hlds", action="store_true")
    test = commands.add_parser("test", help="rebuild/deploy and run scenarios (all three by default)")
    test.add_argument("scenarios", nargs="*", default=list(DEFAULT_SCENARIOS))
    test.add_argument("--no-native-build", action="store_true",
                      help="deploy a source-fingerprinted ARM cross-build without recompiling")
    server = commands.add_parser(
        "server", help="provision, build and launch the persistent ReZE server container")
    server.add_argument("--assets-archive", default="", help="copy a local custom-assets bundle")
    server.add_argument("--with-yapb", action="store_true")
    server.add_argument("--force-configs", action="store_true")
    server.add_argument("--update-hlds", action="store_true")
    server.add_argument("--game-port", type=int, default=27099,
                        help="host/container game port (27015 is intentionally rejected)")
    server.add_argument("--map", default="ze_jurassicpark4")
    server.add_argument("--maxplayers", type=int, default=32)
    server.add_argument("--ticrate", type=int, default=1000)
    server.add_argument("--fastdl-url", default="",
                        help="public HTTP(S) base URL; FastDL remains off without it")
    server.add_argument("--fastdl-port", type=int, default=8080)
    server.add_argument("--no-prepare", action="store_true",
                        help="skip provisioning/compile, but refresh source and deploy the prebuilt artifact")
    commands.add_parser("stop", help="stop the persistent server without deleting its state")
    logs = commands.add_parser("logs", help="print persistent server container logs")
    logs.add_argument("--follow", action="store_true")
    logs.add_argument("--tail", type=int, default=200)
    return result


def build_images(args: argparse.Namespace) -> int:
    """Build the development and x86_64 server images and return Docker's status."""
    dev_build = [
        "docker", "build", "--quiet", "--platform", "linux/amd64",
        "--target", "dev", "--tag", args.image, str(ROOT / "scripts/docker"),
    ]
    server_build = [
        "docker", "build", "--quiet", "--platform", "linux/amd64",
        "--target", "server-amd64", "--tag", args.runtime_image, str(ROOT / "scripts/docker"),
    ]
    if subprocess.call(dev_build):
        return 1
    return subprocess.call(server_build)

def build_cross_image(args: argparse.Namespace) -> int:
    """Build the ARM64 cross-compiler image and return Docker's status."""
    return subprocess.call([
        "docker", "build", "--quiet", "--platform", "linux/arm64",
        "--target", "cross", "--tag", args.cross_image, str(ROOT / "scripts/docker"),
    ])

def run_dev(args: argparse.Namespace, action: str, extra: list[str],
            platform: str = "linux/amd64", image: str = "", volume: str = "") -> int:
    """Run a snapshot-backed helper action and return the container's exit status."""
    with subprocess.Popen(run_arguments(args, action, extra, platform, image, volume),
                          stdin=subprocess.PIPE) as process:
        try:
            if action != "doctor":
                write_snapshot(ROOT, process.stdin, args.include_untracked,
                               getattr(args, "assets_archive", ""))
        finally:
            process.stdin.close()
        return process.wait()


def validate_server_options(args: argparse.Namespace) -> None:
    """Validate server networking and gameplay options, raising ``ValueError`` on misuse."""
    if args.game_port < 1 or args.game_port > 65535:
        raise ValueError("--game-port must be in 1..65535")
    if args.game_port == 27015:
        raise ValueError("Port 27015 is reserved for the live host server; choose another game port.")
    if args.maxplayers < 2 or args.maxplayers > 32:
        raise ValueError("--maxplayers must be in 2..32")
    if args.ticrate < 100 or args.ticrate > 2000:
        raise ValueError("--ticrate must be in 100..2000")
    if not re.fullmatch(r"[A-Za-z0-9_-]+", args.map):
        raise ValueError("--map may contain only letters, digits, underscore and hyphen")
    if args.fastdl_url:
        parsed = urlparse(args.fastdl_url)
        if parsed.scheme not in {"http", "https"} or not parsed.netloc:
            raise ValueError("--fastdl-url must be an absolute http:// or https:// URL")
        if any(c.isspace() or c in {'"', "'"} for c in args.fastdl_url):
            raise ValueError("--fastdl-url cannot contain whitespace or quotes")
        if args.fastdl_port < 1 or args.fastdl_port > 65535:
            raise ValueError("--fastdl-port must be in 1..65535")
        if args.fastdl_port == args.game_port:
            raise ValueError("--fastdl-port and --game-port must be different")


def server_logs(name: str) -> str:
    """Return combined stdout and stderr from the server container's recent logs."""
    result = subprocess.run(["docker", "logs", "--tail", "120", name],
                            capture_output=True, text=True, check=False)
    return result.stdout + result.stderr


def start_server(args: argparse.Namespace, platform: str) -> int:
    """Prepare and start the persistent server, returning zero only after stable startup."""
    name = server_container_name(args.volume)
    exists, running = container_running(name)
    if running:
        raise RuntimeError(
            f"Server container {name} is already running. Use ./scripts/docker.sh stop or "
            "./scripts/docker.sh logs --follow."
        )
    extra = []
    for option in ("with_yapb", "force_configs", "update_hlds"):
        if getattr(args, option, False):
            extra.append("--" + option.replace("_", "-"))
    if args.assets_archive:
        extra += ["--assets-archive", "/workspace/input/assets.tar.gz"]
    if args.no_prepare:
        prepare_status = run_dev(args, "deploy", [])
    else:
        prepare_status = run_dev(args, "prepare", extra)
    if prepare_status:
        return prepare_status
    if exists:
        subprocess.run(["docker", "rm", name], check=True, timeout=30)
    result = subprocess.run(runtime_arguments(args, platform), capture_output=True, text=True,
                            check=False, timeout=30)
    if result.returncode:
        print((result.stdout + result.stderr).strip(), file=sys.stderr)
        return result.returncode

    print(f"[docker] Started {name}; waiting for stable HLDS startup...", flush=True)
    deadline = time.monotonic() + 25
    saw_engine = False
    while time.monotonic() < deadline:
        time.sleep(1)
        exists, running = container_running(name)
        logs = server_logs(name)
        saw_engine = saw_engine or ("ReGameDLL version:" in logs and "Metamod-r v" in logs)
        if exists and not running:
            print(f"[docker] Server exited during startup. Logs follow:\n{logs}", file=sys.stderr)
            return 1
        if saw_engine and time.monotonic() >= deadline - 8:
            print(f"[docker] Server is running: {name}", flush=True)
            print("[docker] Logs: ./scripts/docker.sh logs --follow", flush=True)
            print("[docker] Stop: ./scripts/docker.sh stop", flush=True)
            return 0
    print(f"[docker] Server did not reach a stable ReZE/HLDS startup:\n{server_logs(name)}",
          file=sys.stderr)
    subprocess.run(["docker", "stop", name], capture_output=True, check=False, timeout=30)
    return 1


def main(argv: list[str] | None = None) -> int:
    """Parse command-line arguments, perform the requested operation, and return its status."""
    args = parser().parse_args(argv)
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]*", args.volume):
        raise ValueError("--volume must be a Docker named volume, not a host path")
    if args.jobs < 1:
        raise ValueError("--jobs must be positive")
    if args.watchdog_scale and not 1 <= args.watchdog_scale <= 16:
        raise ValueError("--watchdog-scale must be in 1..16")
    if not args.image or args.image.startswith("-"):
        raise ValueError("--image must be a Docker image reference")
    if not args.runtime_image or args.runtime_image.startswith("-"):
        raise ValueError("--runtime-image must be a Docker image reference")
    if not args.cross_image or args.cross_image.startswith("-"):
        raise ValueError("--cross-image must be a Docker image reference")
    if args.command == "volume":
        print(args.volume)
        return 0
    if args.command == "server":
        validate_server_options(args)
    if args.command == "test":
        for scenario in args.scenarios or list(DEFAULT_SCENARIOS):
            path = Path(scenario)
            if (not path.parts or path.is_absolute() or ".." in path.parts or path.parts[0] != "tests"
                    or path.suffix != ".scenario" or not (ROOT / path).is_file()):
                raise ValueError(f"Expected an existing tests/*.scenario path, got: {scenario}")

    require_docker()
    if args.command in {"stop", "logs"}:
        name = server_container_name(args.volume)
        exists, _ = container_running(name)
        if not exists:
            raise RuntimeError(f"Server container {name} does not exist.")
        if args.command == "stop":
            return subprocess.call(["docker", "stop", name])
        command = ["docker", "logs", "--tail", str(args.tail)]
        if args.follow:
            command.append("--follow")
        command.append(name)
        return subprocess.call(command)
    if args.command == "image":
        return build_images(args)
    if args.command == "cross-image":
        return build_cross_image(args)
    if args.command == "cross-build":
        cross_volume = f"{args.volume}-cross"
        image = subprocess.run(["docker", "image", "inspect", args.cross_image],
                               capture_output=True, check=False)
        if image.returncode:
            raise RuntimeError(
                f"Cross image {args.cross_image!r} is missing. "
                "Run ./scripts/docker.sh cross-image first."
            )
        print(f"[docker] image={args.cross_image} volume={cross_volume} platform=linux/arm64; "
              "native cross-build output is not executable in this image", flush=True)
        returncode = run_dev(
            args, "cross-build", [], "linux/arm64", args.cross_image, cross_volume)
        if returncode:
            print(f"[docker] Cross-build failed; retained state in volume {cross_volume}.",
                  file=sys.stderr)
        return returncode
    if args.command == "server":
        platform, _ = docker_platform()
        image = subprocess.run(["docker", "image", "inspect", args.runtime_image],
                               capture_output=True, check=False)
        if image.returncode:
            raise RuntimeError(
                f"Runtime image {args.runtime_image!r} is missing. Run ./scripts/docker.sh image first."
            )
        print(f"[docker] server platform={platform}; game_port={args.game_port}; "
              f"volume={args.volume}; source is not host-mounted", flush=True)
        return start_server(args, platform)

    extra = []
    if args.command in ("prepare", "provision", "verify"):
        for name in ("with_yapb", "no_amxx", "no_models", "force_configs", "update_hlds"):
            if getattr(args, name, False):
                extra.append("--" + name.replace("_", "-"))
        if args.assets_archive:
            extra += ["--assets-archive", "/workspace/input/assets.tar.gz"]
    elif args.command == "test":
        extra = (["--no-native-build"] if args.no_native_build else []) + \
                (args.scenarios or list(DEFAULT_SCENARIOS))

    image = subprocess.run(["docker", "image", "inspect", args.image], capture_output=True, check=False)
    if image.returncode:
        raise RuntimeError(f"Image {args.image!r} is missing. Run ./scripts/docker.sh image first.")
    print(f"[docker] image={args.image} volume={args.volume} platform=linux/amd64; "
          "dev/test has no published ports", flush=True)
    returncode = run_dev(args, args.command, extra)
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
