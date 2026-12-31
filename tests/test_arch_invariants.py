#!/usr/bin/env python3
"""Unit tests for scripts/check_arch_invariants.py and check_agent_docs budget."""

from __future__ import annotations

import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

REPO_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO_ROOT / "scripts"))

import check_agent_docs as agent_docs  # noqa: E402
import check_arch_invariants as arch  # noqa: E402


class ArchInvariantsTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)

    def tearDown(self):
        self._tmp.cleanup()

    def _write(self, rel: str, content: str) -> Path:
        path = self.root / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content, encoding="utf-8")
        return path

    def test_real_repository_passes_all_invariants(self):
        errors, warnings, checked = arch.check_arch_invariants(REPO_ROOT)
        self.assertEqual(errors, [], "\n".join(errors))
        self.assertEqual(warnings, [], "\n".join(warnings))
        self.assertGreater(checked, 100)

    def test_cpp_nondeterministic_macros_and_comments(self):
        self._write(
            "native/src/ok.cpp",
            '// Never use __DATE__ or __TIME__\nconst char* build = "reproducible";\n',
        )
        errors, _, _ = arch.check_arch_invariants(self.root)
        self.assertEqual(errors, [])

        self._write("native/src/bad.cpp", 'const char* d = __DATE__;\nconst char* t = __TIME__;\n')
        errors, _, _ = arch.check_arch_invariants(self.root)
        self.assertEqual(len(errors), 2)
        self.assertTrue(all("cpp-no-nondeterministic-macros" in e for e in errors))

    def test_cpp_hot_path_blocking_allowlist(self):
        self._write("native/src/js/storage.cpp", "void f(int fd) { ::fsync(fd); }\n")
        self._write("native/src/js_bindings/file_writer.h", "void fw(int fd) { ::fsync(fd); }\n")
        self._write("native/src/js/pbkdf2_worker.cpp", "void g() { HashPasswordPbkdf2Hex(\"a\", \"b\", 1); }\n")
        errors, _, _ = arch.check_arch_invariants(self.root)
        self.assertEqual(errors, [])

        self._write("native/src/bad_tick.cpp", "void h(int fd) { ::fsync(fd); HashPasswordPbkdf2Hex(\"a\", \"b\", 1); }\n")
        errors, _, _ = arch.check_arch_invariants(self.root)
        self.assertEqual(len(errors), 2)
        self.assertTrue(all("cpp-hot-path-blocking" in e for e in errors))

    def test_fastdl_safe_io_bans_builtin_open_but_allows_attribute_open(self):
        self._write("scripts/fastdl/ok.py", "def f(opener, req):\n    return opener.open(req)\n")
        errors, _, _ = arch.check_arch_invariants(self.root)
        self.assertEqual(errors, [])

        self._write(
            "scripts/fastdl/bad.py",
            "from pathlib import Path\n"
            "open('/tmp/x')\n"
            "Path('/tmp/y').read_text()\n"
            "Path('/tmp/z').read_bytes()\n",
        )
        errors, _, _ = arch.check_arch_invariants(self.root)
        self.assertEqual(len(errors), 3)
        self.assertTrue(all("py-fastdl-safe-io" in e for e in errors))

    def test_js_lifecycle_symmetry_and_cleanup_ratchet(self):
        self._write(
            "native/scripts/main.js",
            (
                "const lifecycleModules = [\n"
                '  { id: "alpha", initialize: a, snapshot: sa, restore: ra, cleanup: ca },\n'
                '  { id: "beta", initialize: b, snapshot: sb, cleanup: cb },\n'
                '  { id: "economy", initialize: e, snapshot: se },\n'
                "];\n"
            ),
        )
        errors, _, _ = arch.check_arch_invariants(self.root)
        self.assertEqual(len(errors), 2)
        self.assertIn("module 'economy' has snapshot without restore", errors[1])
        self.assertIn("module 'beta' has snapshot without restore", errors[0])
        self.assertIn("js-lifecycle-symmetry", errors[0])

    @patch.object(arch, "LIFECYCLE_ASYMMETRY_ALLOWLIST", frozenset({"economy"}))
    def test_js_lifecycle_ratchet_auto_tightens_when_debt_fixed(self):
        # Asymmetric allowlist entry 'economy' becoming symmetric must FAIL so AI removes it.
        entries = "\n".join(
            f'  {{ id: "m{i}", initialize: fn{i}, cleanup: c{i} }},'
            for i in range(20)
        )
        self._write(
            "native/scripts/main.js",
            (
                "const lifecycleModules = [\n"
                '  { id: "economy", initialize: e, snapshot: se, restore: re, cleanup: ce },\n'
                f"{entries}\n"
                "];\n"
            ),
        )
        errors, _, _ = arch.check_arch_invariants(self.root)
        self.assertTrue(any("lower MAX_LIFECYCLE_MISSING_CLEANUP to 0" in e for e in errors), errors)
        self.assertTrue(any("remove 'economy' from LIFECYCLE_ASYMMETRY_ALLOWLIST" in e for e in errors), errors)

    def test_js_lifecycle_cleanup_ratchet_fails_above_ceiling(self):
        entries = "\n".join(
            f'  {{ id: "m{i}", initialize: fn{i} }},'
            for i in range(arch.MAX_LIFECYCLE_MISSING_CLEANUP + 1)
        )
        self._write("native/scripts/main.js", f"const lifecycleModules = [\n{entries}\n];\n")
        errors, _, _ = arch.check_arch_invariants(self.root)
        self.assertTrue(any("lack cleanup" in e for e in errors), errors)

    def test_js_no_new_raw_client_command(self):
        self._write(
            "native/scripts/addons/commented.js",
            '// reze.on("client_command", () => {});\nexport const ok = true;\n',
        )
        self._write(
            "native/scripts/addons/items.js",
            'reze.on("client_command", () => {});\n',
        )
        errors, warnings, _ = arch.check_arch_invariants(self.root)
        self.assertEqual(errors, [])
        self.assertEqual(warnings, [])

        # Cleaning up an allowlisted file must FAIL so the AI removes it from the allowlist.
        self._write("native/scripts/addons/items.js", "export const migrated = true;\n")
        errors, _, _ = arch.check_arch_invariants(self.root)
        self.assertEqual(len(errors), 1)
        self.assertIn("remove 'native/scripts/addons/items.js' from RAW_CLIENT_COMMAND_ALLOWLIST", errors[0])

        self._write("native/scripts/addons/items.js", 'reze.on("client_command", () => {});\n')
        self._write(
            "native/scripts/addons/new_addon.js",
            'reze.on("client_command", (ev) => {});\n',
        )
        errors, _, _ = arch.check_arch_invariants(self.root)
        self.assertEqual(len(errors), 1)
        self.assertIn("js-no-new-raw-client-command", errors[0])

    def test_ci_release_artifact_liveness(self):
        self._write(
            ".github/workflows/release.yml",
            'steps:\n  - run: |\n      echo ok > "build/release/orphan-bundle-${TAG_NAME}.tar.gz"\n',
        )
        self._write("scripts/ci/release-github.sh", "#!/usr/bin/env bash\necho ok\n")
        errors, _, _ = arch.check_arch_invariants(self.root)
        self.assertEqual(len(errors), 1)
        self.assertIn("ci-release-artifact-liveness", errors[0])
        self.assertIn("orphan-bundle-", errors[0])

        self._write(
            "scripts/ci/release-github.sh",
            'artifacts=("orphan-bundle-${tag}.tar.gz")\n',
        )
        errors, _, _ = arch.check_arch_invariants(self.root)
        self.assertEqual(errors, [])

    def test_agents_md_budget_check(self):
        self.assertEqual(agent_docs.check_agents_md_budget("AGENTS.md", 3500), [])
        errs = agent_docs.check_agents_md_budget("AGENTS.md", 3501)
        self.assertEqual(len(errs), 1)
        self.assertIn("3500-byte lean routing budget", errs[0])
        self.assertEqual(agent_docs.check_agents_md_budget("docs/GITOPS.md", 50000), [])

    def test_real_agent_docs_pass_via_cli(self):
        proc = subprocess.run(
            [sys.executable, "-B", str(REPO_ROOT / "scripts/check_agent_docs.py"), "--root", str(REPO_ROOT)],
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)


if __name__ == "__main__":
    unittest.main()
