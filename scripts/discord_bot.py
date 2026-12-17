#!/usr/bin/env python3
"""ReZE Native zero-dependency Discord companion bot entrypoint."""

import os
import sys

_SCRIPTS_DIR = os.path.dirname(os.path.abspath(__file__))
_BOT_DIR = os.path.join(_SCRIPTS_DIR, "discord_bot")
_FASTDL_DIR = os.path.join(_SCRIPTS_DIR, "fastdl")
for _d in (_BOT_DIR, _FASTDL_DIR):
    if _d not in sys.path:
        sys.path.insert(0, _d)

from bot import main  # noqa: E402

if __name__ == "__main__":
    raise SystemExit(main())
