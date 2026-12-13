#!/usr/bin/env python3
"""Parity tests between configs/server.cfg.example and scripts/install/_config.py."""

import os
import sys
import tempfile
import unittest

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCRIPTS_DIR = os.path.join(REPO_ROOT, "scripts")
EXAMPLE_CFG = os.path.join(REPO_ROOT, "configs", "server.cfg.example")

sys.dont_write_bytecode = True
sys.path.insert(0, SCRIPTS_DIR)
from install._config import write_server_cfg  # noqa: E402


def parse_active_directives(text: str) -> list[tuple[str, str]]:
    """Extract ordered (directive, value) pairs from non-comment server.cfg lines."""
    directives: list[tuple[str, str]] = []
    for raw in text.splitlines():
        line = raw.strip()
        if not line or line.startswith("//") or line.startswith(";"):
            continue
        parts = line.split(None, 1)
        key = parts[0]
        val = parts[1].strip() if len(parts) > 1 else ""
        directives.append((key, val))
    return directives


class ServerCfgParityTests(unittest.TestCase):
    def test_example_and_generated_server_cfg_have_exact_cvar_parity(self):
        with open(EXAMPLE_CFG, "r", encoding="utf-8") as fh:
            example_text = fh.read()

        with tempfile.TemporaryDirectory() as tmp:
            generated_path = os.path.join(tmp, "server.cfg")
            write_server_cfg(generated_path, public_ip="", fastdl_port=8080)
            with open(generated_path, "r", encoding="utf-8") as fh:
                generated_text = fh.read()

        example_directives = [
            (k, "<REDACTED>" if k == "rcon_password" else v)
            for k, v in parse_active_directives(example_text)
        ]
        generated_directives = [
            (k, "<REDACTED>" if k == "rcon_password" else v)
            for k, v in parse_active_directives(generated_text)
        ]

        self.assertEqual(
            example_directives,
            generated_directives,
            "configs/server.cfg.example and scripts/install/_config.py must stay at exact cvar parity",
        )

    def test_sv_filterban_and_revoice_guidance_present_in_both(self):
        with open(EXAMPLE_CFG, "r", encoding="utf-8") as fh:
            example_text = fh.read()

        with tempfile.TemporaryDirectory() as tmp:
            generated_path = os.path.join(tmp, "server.cfg")
            write_server_cfg(generated_path, public_ip="", fastdl_port=8080)
            with open(generated_path, "r", encoding="utf-8") as fh:
                generated_text = fh.read()

        for label, text in (
            ("configs/server.cfg.example", example_text),
            ("scripts/install/_config.py", generated_text),
        ):
            with self.subTest(source=label):
                directives = dict(parse_active_directives(text))
                self.assertEqual(directives.get("sv_filterban"), "1")
                self.assertIn("ReUnion", text)
                self.assertIn("ReVoice", text)


if __name__ == "__main__":
    unittest.main()
