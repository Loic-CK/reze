#!/usr/bin/env python3
"""Tests for standalone fuzz harnesses, nightly E2E runner, coverage script, and workflow YAML."""

from __future__ import annotations

import os
from pathlib import Path
import random
import re
import shutil
import subprocess
import tempfile
import unittest

try:
    import yaml
except ImportError:  # pragma: no cover
    yaml = None

REPO_ROOT = Path(__file__).resolve().parents[1]
NATIVE_SRC = REPO_ROOT / "native" / "src"
FUZZ_DIR = REPO_ROOT / "tests" / "fuzz"
NIGHTLY_SH = REPO_ROOT / "scripts" / "run-nightly-e2e.sh"
COVERAGE_SH = REPO_ROOT / "scripts" / "run-coverage.sh"
NIGHTLY_YML = REPO_ROOT / ".github" / "workflows" / "nightly-e2e.yml"

HARNESSES = [
    (
        "fuzz_mini_json",
        FUZZ_DIR / "fuzz_mini_json.cpp",
        [NATIVE_SRC / "world" / "mini_json.cpp"],
        [
            b"",
            b'{"name":"ze_test","filter":[{"classname":"func_*"}],"n":-12.5e+2,"ok":true,"x":null}',
            b'{"unterminated": [1, 2, ',
            b"\xef\xbb\xbf" + b"[" * 100 + b"]" * 100,
            b"\x00\xff\xfe\\uD800\\uZZZZ\"foo\"\n",
        ],
    ),
    (
        "fuzz_bsp_entity_parser",
        FUZZ_DIR / "fuzz_bsp_entity_parser.cpp",
        [
            NATIVE_SRC / "world" / "bsp_entity_parser.cpp",
            NATIVE_SRC / "world" / "bsp_causal.cpp",
        ],
        [
            b"",
            (
                b'{\n"classname" "worldspawn"\n"message" "ze_escape"\n}\n'
                b'{\n"classname" "trigger_multiple"\n"model" "*1"\n"target" "door_1"\n}\n'
                b'{\n"classname" "func_door"\n"targetname" "door_1"\n"model" "*999999"\n}\n'
            ),
            b'{"classname" "func_button"\n"origin" "1 2',
            b"{{" * 64 + b' "a" "b"\x00' + b"}}" * 32,
            b'{\n"classname" "multi_manager"\n"hold 15 sec" "0"\n"model" "*-5"\n}\n',
        ],
    ),
    (
        "fuzz_stripper",
        FUZZ_DIR / "fuzz_stripper.cpp",
        [
            NATIVE_SRC / "world" / "stripper.cpp",
            NATIVE_SRC / "world" / "mini_json.cpp",
        ],
        [
            b"",
            (
                b'{\n"classname" "worldspawn"\n}\n'
                b'{\n"classname" "func_door"\n"targetname" "bad_gate"\n}\n'
                b'{\n"classname" "func_button"\n"locked_sound" "1"\n"wait" "1"\n}\n'
            ),
            b"\x01"
            + b'{"enabled":true,"filter":[{"classname":"env_shake"}],"add":[{"classname":"info_target"}]}'
            + b"\x00"
            + b'{\n"classname" "env_shake"\n}\n',
            b"\x01" + b"{not valid json" + b"\x00" + b'{\n"classname" "worldspawn"\n',
            b'{\n"classname" "unclosed"\n',
        ],
    ),
    (
        "fuzz_nextclient_crypto",
        FUZZ_DIR / "fuzz_nextclient_crypto.cpp",
        [NATIVE_SRC / "bridge" / "nextclient_crypto.cpp"],
        [
            b"",
            (
                b"-----BEGIN PUBLIC KEY-----\n"
                b"MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA3hcl4hEcY1SgE7Sui8Pu\n"
                b"m0bq9phV1p0JHr3BPIaFDwgCbfbSFIh1v5Kn462gyUGj0u7urC2sw3EHWWrO0uar\n"
                b"56sMRJNWP2tHRNrvsmmiIORGA93RZvqn88t4x8b6Y9pxoQvcntILepl4IaYKMIz1\n"
                b"gyO21hsRi2P6wG2vGx1IXOmxRk5bVe+EfSeo2WuaedmMA/Iq9AtQ4y10gmOeBZTx\n"
                b"DlvqWQtIxXBbaJNLSvge67c/+TcQSCsqYzDXfxJGiTSRU6e7Vl+eCTVYfXdKOT2n\n"
                b"+vwQVwv4rbgVOFjYftB4fxk9eXPNyZ0bSvMbESm0LucJNpWqrTr5tYAxNfN3tmy3\n"
                b"LQIDAQAB\n"
                b"-----END PUBLIC KEY-----\n"
            ),
            b"a" * 64,
            b"\x00\xff^0^m^^" * 64,
            bytes(range(256)) * 2,
        ],
    ),
]


def _sanitizers_supported(tmp_dir: Path) -> bool:
    probe_cpp = tmp_dir / "asan_probe.cpp"
    probe_bin = tmp_dir / "asan_probe"
    probe_cpp.write_text("int main() { return 0; }\n", encoding="utf-8")
    res = subprocess.run(
        ["g++", "-std=c++20", "-fsanitize=address,undefined", str(probe_cpp), "-o", str(probe_bin)],
        capture_output=True,
        text=True,
        timeout=30,
    )
    if res.returncode != 0:
        return False
    run = subprocess.run([str(probe_bin)], capture_output=True, text=True, timeout=15)
    return run.returncode == 0


class FuzzAndNightlyTest(unittest.TestCase):
    def test_fuzz_harnesses_standalone_smoke(self) -> None:
        if shutil.which("g++") is None:
            self.skipTest("g++ not available")

        rng = random.Random(20261218)
        with tempfile.TemporaryDirectory(prefix="reze_fuzz_test_") as tmp:
            tmp_dir = Path(tmp)
            use_san = _sanitizers_supported(tmp_dir)
            base_flags = ["g++", "-std=c++20", "-O1", "-Wall", "-Wextra", "-I", str(NATIVE_SRC)]
            if use_san:
                base_flags.append("-fsanitize=address,undefined")

            for name, harness, deps, samples in HARNESSES:
                with self.subTest(harness=name, sanitizers=use_san):
                    self.assertTrue(harness.is_file(), f"missing {harness}")
                    src_text = harness.read_text(encoding="utf-8")
                    self.assertIn("REZE_LIBFUZZER", src_text)
                    self.assertIn("LLVMFuzzerTestOneInput", src_text)

                    exe = tmp_dir / name
                    cmd = base_flags + [str(harness)] + [str(d) for d in deps] + ["-o", str(exe)]
                    comp = subprocess.run(cmd, capture_output=True, text=True, timeout=120)
                    self.assertEqual(comp.returncode, 0, f"Compile failed for {name}:\n{comp.stderr}")

                    # Write adversarial + randomized corpus files and pass all via argv.
                    corpus_files: list[str] = []
                    for idx, payload in enumerate(samples):
                        fp = tmp_dir / f"{name}_sample_{idx}.bin"
                        fp.write_bytes(payload)
                        corpus_files.append(str(fp))
                    for idx in range(5):
                        length = rng.choice([1, 17, 196, 256, 1024])
                        fp = tmp_dir / f"{name}_rand_{idx}.bin"
                        fp.write_bytes(rng.randbytes(length))
                        corpus_files.append(str(fp))

                    env = os.environ.copy()
                    env["ASAN_OPTIONS"] = "detect_leaks=1:abort_on_error=1"
                    env["UBSAN_OPTIONS"] = "print_stacktrace=1:halt_on_error=1"
                    run = subprocess.run(
                        [str(exe)] + corpus_files,
                        capture_output=True,
                        timeout=60,
                        env=env,
                    )
                    self.assertEqual(
                        run.returncode,
                        0,
                        f"{name} crashed or leaked:\n{run.stderr.decode('utf-8', 'replace')}",
                    )

                    # Also verify stdin mode works on empty input.
                    stdin_run = subprocess.run(
                        [str(exe)],
                        input=b"",
                        capture_output=True,
                        timeout=30,
                        env=env,
                    )
                    self.assertEqual(
                        stdin_run.returncode,
                        0,
                        f"{name} stdin empty failed:\n{stdin_run.stderr.decode('utf-8', 'replace')}",
                    )

    def test_nightly_list_discovers_all_scenarios_and_guards_live_port(self) -> None:
        self.assertTrue(NIGHTLY_SH.is_file())
        self.assertTrue(os.access(NIGHTLY_SH, os.X_OK), f"{NIGHTLY_SH} must be executable")

        expected = sorted(p.relative_to(REPO_ROOT).as_posix() for p in (REPO_ROOT / "tests").glob("*.scenario"))
        self.assertEqual(len(expected), 10, f"expected 10 scenarios, found {len(expected)}: {expected}")

        res = subprocess.run([str(NIGHTLY_SH), "--list"], capture_output=True, text=True, timeout=15)
        self.assertEqual(res.returncode, 0, res.stderr)
        actual = [line.strip() for line in res.stdout.splitlines() if line.strip()]
        self.assertEqual(actual, expected)

        for bad_port in ("27015", "027015"):
            guard = subprocess.run(
                [str(NIGHTLY_SH), "--port", bad_port, "--list"],
                capture_output=True,
                text=True,
                timeout=15,
            )
            self.assertNotEqual(guard.returncode, 0, f"must refuse live port {bad_port}")
            self.assertIn("27015", guard.stderr)

    def test_coverage_dry_run_exits_cleanly(self) -> None:
        self.assertTrue(COVERAGE_SH.is_file())
        self.assertTrue(os.access(COVERAGE_SH, os.X_OK), f"{COVERAGE_SH} must be executable")

        res = subprocess.run([str(COVERAGE_SH), "--dry-run"], capture_output=True, text=True, timeout=15)
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertIn("[DRY-RUN]", res.stdout)

    def test_nightly_workflow_yaml_pinned_and_safe(self) -> None:
        self.assertTrue(NIGHTLY_YML.is_file())
        raw = NIGHTLY_YML.read_text(encoding="utf-8")
        self.assertNotIn("27015", raw)

        # Every `uses:` reference must be pinned to a 40-hex commit SHA.
        uses_refs = re.findall(r"^\s*uses:\s*(\S+)", raw, flags=re.MULTILINE)
        self.assertGreaterEqual(len(uses_refs), 2)
        for ref in uses_refs:
            self.assertRegex(ref, r"^[^@]+@[0-9a-f]{40}$", f"unpinned action reference: {ref}")

        if yaml is None:
            self.skipTest("PyYAML not installed")
        doc = yaml.safe_load(raw)
        self.assertIsInstance(doc, dict)
        triggers = doc.get("on") if "on" in doc else doc.get(True)
        self.assertIsInstance(triggers, dict)
        self.assertIn("workflow_dispatch", triggers)
        self.assertIn("schedule", triggers)
        job = doc["jobs"]["nightly-e2e"]
        self.assertEqual(job["runs-on"], ["self-hosted", "linux", "x64"])
        upload_steps = [s for s in job["steps"] if "upload-artifact" in s.get("uses", "")]
        self.assertEqual(len(upload_steps), 1)
        self.assertEqual(upload_steps[0].get("if"), "always()")


if __name__ == "__main__":
    unittest.main()
