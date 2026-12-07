#!/usr/bin/env python3
"""Unit tests for scripts/check_repo_hygiene.py and gitops-check.sh discovery."""
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO_ROOT / "scripts"))

import check_repo_hygiene as hygiene  # noqa: E402


class RepoHygieneTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)
        self._write(
            "native/scripts/core/constants.js",
            "export const MAX_SLOTS = 33;\nexport const CSW_HEGRENADE = 4;\n",
        )
        self._write(
            "native/scripts/core/utils.js",
            (
                "export function clamp(v, lo, hi) {\n"
                "  return v < lo ? lo : v > hi ? hi : v;\n"
                "}\n"
                "export async function helperAsync() {}\n"
            ),
        )

    def tearDown(self):
        self._tmp.cleanup()

    def _write(self, rel: str, content: str) -> Path:
        path = self.root / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content, encoding="utf-8")
        return path

    def test_clean_repo_passes(self):
        self._write(
            "native/scripts/addons/clean.js",
            (
                'import { CSW_HEGRENADE } from "../core/constants.js";\n'
                'import { clamp } from "../core/utils.js";\n'
                "export const FOO = clamp(CSW_HEGRENADE, 0, 10);\n"
            ),
        )
        errors, warnings, checked = hygiene.check_repo_hygiene(self.root)
        self.assertEqual(errors, [])
        self.assertEqual(warnings, [])
        self.assertEqual(checked, 3)

    def test_duplicate_constant_fails(self):
        self._write(
            "native/scripts/addons/dup_const.js",
            "const CSW_HEGRENADE = 4;\nexport const x = CSW_HEGRENADE;\n",
        )
        errors, _, _ = hygiene.check_repo_hygiene(self.root)
        self.assertEqual(len(errors), 1)
        self.assertIn("Duplicate canonical constant 'CSW_HEGRENADE'", errors[0])

    def test_duplicate_util_without_import_fails(self):
        self._write(
            "native/scripts/addons/dup_fn.js",
            "function clamp(v, lo, hi) { return v; }\nexport const y = clamp(1, 0, 2);\n",
        )
        errors, _, _ = hygiene.check_repo_hygiene(self.root)
        self.assertEqual(len(errors), 1)
        self.assertIn("Duplicate canonical helper 'clamp'", errors[0])

    def test_thin_wrapper_importing_aliased_util_passes(self):
        self._write(
            "native/scripts/addons/wrapper.js",
            (
                'import { clamp as sharedClamp } from "../core/utils.js";\n'
                "export function clamp(v) { return sharedClamp(v, 0, 100); }\n"
            ),
        )
        errors, _, _ = hygiene.check_repo_hygiene(self.root)
        self.assertEqual(errors, [])

    def test_comments_do_not_trigger_false_positives(self):
        self._write(
            "native/scripts/addons/comments.js",
            (
                "// const CSW_HEGRENADE = 4;\n"
                "/* function clamp(v, lo, hi) { return v; } */\n"
                "export const OK = true;\n"
            ),
        )
        errors, _, _ = hygiene.check_repo_hygiene(self.root)
        self.assertEqual(errors, [])

    def test_file_size_ceiling_and_allowlist(self):
        big = "export const x = 1;\n" * 1001
        self._write("native/scripts/addons/too_big.js", big)
        self._write("native/src/engine_api.h", "// header\n" * 1050)
        self._write("native/scripts/types/reze.d.ts", "declare const x: number;\n" * 1050)
        self._write("configs/reze/rpg.json", "{}\n" * 1050)

        errors, _, _ = hygiene.check_repo_hygiene(self.root)
        self.assertEqual(len(errors), 1)
        self.assertIn("native/scripts/addons/too_big.js", errors[0])
        self.assertIn("1001 lines", errors[0])

    def test_staged_watch_zone_emits_warning_only(self):
        medium = "export const x = 1;\n" * 750
        self._write("native/scripts/addons/watch.js", medium)
        errors, warnings, checked = hygiene.check_repo_hygiene(
            self.root,
            files=["native/scripts/addons/watch.js"],
        )
        self.assertEqual(errors, [])
        self.assertEqual(checked, 1)
        self.assertEqual(len(warnings), 1)
        self.assertIn("[WARN] Staged file exceeds 700-line target", warnings[0])

    def test_real_repository_passes(self):
        proc = subprocess.run(
            [sys.executable, "-B", str(REPO_ROOT / "scripts/check_repo_hygiene.py"), "--root", str(REPO_ROOT)],
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("[check_repo_hygiene] OK:", proc.stdout)

    def test_gitops_check_recursively_discovers_new_subdirs(self):
        for rel in (
            "scripts/gitops-check.sh",
            "scripts/check_js_modules.py",
            "scripts/check_repo_hygiene.py",
        ):
            src = REPO_ROOT / rel
            dst = self.root / rel
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, dst)
        self._write("VERSION", "3.0.0-beta.2\n")
        self._write("scripts/new_sub/bad.sh", "#!/usr/bin/env bash\nif true; then\n")
        self._write("scripts/new_sub/bad.py", "def broken(:\n    pass\n")

        subprocess.run(["git", "init"], cwd=self.root, check=True, capture_output=True)
        subprocess.run(["git", "config", "user.name", "ReZE Dev"], cwd=self.root, check=True)
        subprocess.run(["git", "config", "user.email", "reze-dev@localhost"], cwd=self.root, check=True)
        subprocess.run(["git", "add", "-A"], cwd=self.root, check=True)

        env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
        proc = subprocess.run(
            ["bash", str(self.root / "scripts/gitops-check.sh"), "--skip-build"],
            cwd=self.root,
            env=env,
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertNotEqual(proc.returncode, 0)
        combined = proc.stdout + proc.stderr
        self.assertIn("bash -n syntax error in scripts/new_sub/bad.sh", combined)
        self.assertIn("Python syntax error in", combined)
        self.assertIn("scripts/new_sub/bad.py", combined)


if __name__ == "__main__":
    unittest.main()
