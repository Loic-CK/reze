"""ReZE Native zero-dependency Discord companion bot package."""

import os
import sys

_SCRIPTS_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
_FASTDL_DIR = os.path.join(_SCRIPTS_DIR, "fastdl")
if _FASTDL_DIR not in sys.path:
    sys.path.insert(0, _FASTDL_DIR)
