#!/usr/bin/env python3
"""Contract & runtime tests for the ReZE multi-language JSON i18n core (`i18n-core`)."""

import json
import re
import shutil
import subprocess
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
LANG_DIR = ROOT / "configs" / "reze" / "lang"
REQUIRED_LANGS = ("en", "es", "pt", "tr", "ro", "fr")
PLACEHOLDER_RE = re.compile(r"\{([a-zA-Z0-9_]+)\}")
FORBIDDEN_KEYS = {"__proto__", "constructor", "prototype"}
BAD_CONTROL_RE = re.compile(r"[\x00-\x08\x0b-\x1f\x7f]")


def flatten_dict(obj, prefix="", depth=0):
    out = {}
    if not isinstance(obj, dict) or depth > 2:
        return out
    for k, v in obj.items():
        if k in FORBIDDEN_KEYS:
            raise AssertionError(f"Forbidden prototype-pollution key {k!r} found in locale JSON")
        full = f"{prefix}.{k}" if prefix else k
        if isinstance(v, str):
            out[full] = v
        elif isinstance(v, dict) and depth < 2:
            out.update(flatten_dict(v, full, depth + 1))
        else:
            raise AssertionError(f"Unsupported value type at {full!r}: {type(v).__name__}")
    return out


class I18nCoreTests(unittest.TestCase):
    def test_all_six_locale_catalogs_exist_and_have_exact_key_and_placeholder_parity(self):
        en_path = LANG_DIR / "en.json"
        self.assertTrue(en_path.is_file(), "Missing canonical configs/reze/lang/en.json")
        en_flat = flatten_dict(json.loads(en_path.read_text(encoding="utf-8")))
        self.assertGreaterEqual(len(en_flat), 100, "Expected comprehensive player-facing catalog in en.json")

        for code in REQUIRED_LANGS:
            path = LANG_DIR / f"{code}.json"
            with self.subTest(lang=code):
                self.assertTrue(path.is_file(), f"Missing locale catalog: {path}")
                data = json.loads(path.read_text(encoding="utf-8"))
                self.assertIsInstance(data, dict)
                flat = flatten_dict(data)
                self.assertEqual(flat.get("meta.code"), code, f"{code}.json meta.code mismatch")

                missing = sorted(set(en_flat) - set(flat))
                extra = sorted(set(flat) - set(en_flat))
                self.assertEqual(missing, [], f"{code}.json missing keys: {missing}")
                self.assertEqual(extra, [], f"{code}.json has extra orphan keys: {extra}")

                for key, en_val in en_flat.items():
                    loc_val = flat[key]
                    self.assertTrue(loc_val.strip(), f"{code}.json key {key!r} must be non-empty")
                    self.assertTrue(
                        loc_val.isascii(),
                        f"{code}.json key {key!r} must contain 7-bit GoldSrc-safe ASCII only: {loc_val!r}",
                    )
                    self.assertIsNone(
                        BAD_CONTROL_RE.search(loc_val),
                        f"{code}.json key {key!r} contains disallowed control chars",
                    )
                    en_ph = sorted(PLACEHOLDER_RE.findall(en_val))
                    loc_ph = sorted(PLACEHOLDER_RE.findall(loc_val))
                    self.assertEqual(
                        loc_ph,
                        en_ph,
                        f"{code}.json key {key!r} placeholder mismatch: got {loc_ph}, expected {en_ph}",
                    )
                    byte_len = len(loc_val.encode("utf-8"))
                    chat_budget = (
                        220
                        if code == "en" and key == "profiles.line_career"
                        else 185
                    )
                    if key.startswith("hud.") and not key.endswith(("_changed", "_toggled")):
                        self.assertLessEqual(
                            byte_len,
                            96,
                            f"{code}.json HUD key {key!r} exceeds GoldSrc 96-byte budget ({byte_len}B)",
                        )
                    else:
                        self.assertLessEqual(
                            byte_len,
                            chat_budget,
                            f"{code}.json key {key!r} exceeds {chat_budget}-byte translation template budget ({byte_len}B)",
                        )

    def test_core_i18n_module_stays_under_400_lines_and_schemas_include_i18n(self):
        i18n_js = ROOT / "native" / "scripts" / "core" / "i18n.js"
        line_count = len(i18n_js.read_text(encoding="utf-8").splitlines())
        self.assertLess(line_count, 400, f"core/i18n.js must stay strictly <400 lines (got {line_count})")

        core_schema = json.loads((ROOT / "configs" / "schemas" / "core.schema.json").read_text(encoding="utf-8"))
        map_schema = json.loads((ROOT / "configs" / "schemas" / "map.schema.json").read_text(encoding="utf-8"))
        self.assertIn("i18n", core_schema.get("properties", {}))
        self.assertIn("i18n", map_schema.get("properties", {}))

    def test_js_i18n_runtime_fallback_reload_profile_persistence_and_sdk(self):
        node = shutil.which("node")
        self.assertIsNotNone(node, "Node.js is required for i18n runtime tests")
        proc = subprocess.run(
            [node, "--no-warnings", "tests/i18n_test.mjs"],
            cwd=ROOT,
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(
            proc.returncode,
            0,
            f"tests/i18n_test.mjs failed:\nSTDOUT:\n{proc.stdout}\nSTDERR:\n{proc.stderr}",
        )


if __name__ == "__main__":
    unittest.main()
