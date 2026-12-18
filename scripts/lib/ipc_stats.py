"""Shared filesystem inspection helpers for ReZE file-based IPC directories."""

from __future__ import annotations

import os


def count_regular_files(directory: str, suffix: str = "") -> int:
    """Count regular, non-hidden, non-symlink files inside ``directory``."""
    try:
        if not directory or not os.path.isdir(directory) or os.path.islink(directory):
            return 0
        count = 0
        for name in os.listdir(directory):
            if name.startswith(".") or (suffix and not name.endswith(suffix)):
                continue
            full_path = os.path.join(directory, name)
            if not os.path.islink(full_path) and os.path.isfile(full_path):
                count += 1
        return count
    except OSError:
        return 0


def count_dead_letter_files(dl_dir: str) -> int:
    """Return count of quarantined regular non-hidden files in a dead_letter dir."""
    return count_regular_files(dl_dir)
