"""Finished models, kept by photo and quality so the same photo is never paid for twice.

Files are named `<sha256 of the photo>-<quality>-<settings>.glb`. They are hard links to the copy in
the car's own folder where the disk allows it, so a cached model takes no extra space while its car
exists, and deleting the car leaves the cached one behind.
"""

from __future__ import annotations

import hashlib
import json
import os
import shutil
from pathlib import Path

from .generation import QUALITY


def model_key(photo: Path, quality: str) -> str:
    """The photo as it's sent to the AI, so a renamed file or different metadata still matches."""
    image = hashlib.sha256(photo.read_bytes()).hexdigest()
    # Changing what a quality setting means makes the old models stop matching.
    settings = json.dumps(QUALITY[quality], sort_keys=True).encode()
    return f"{image}-{quality}-{hashlib.sha256(settings).hexdigest()[:8]}"


def _link(source: Path, target: Path) -> None:
    partial = target.with_suffix(".part")
    partial.unlink(missing_ok=True)
    try:
        os.link(source, partial)
    except OSError:  # another disk, or one without hard links
        shutil.copyfile(source, partial)
    partial.replace(target)


class ModelCache:
    def __init__(self, folder: Path, max_bytes: int):
        self.folder = folder
        self.max_bytes = max_bytes
        self.on = max_bytes > 0
        folder.mkdir(parents=True, exist_ok=True)

    def path(self, key: str) -> Path:
        return self.folder / f"{key}.glb"

    def has(self, key: str) -> bool:
        return self.path(key).is_file()

    def take(self, key: str, target: Path) -> bool:
        """Put the cached model at target. False when there isn't one."""
        try:
            _link(self.path(key), target)
        except FileNotFoundError:
            return False
        return True

    def keep(self, key: str, model: Path) -> None:
        if self.has(key):
            return
        _link(model, self.path(key))
        self._trim()

    def drop(self, key: str) -> None:
        self.path(key).unlink(missing_ok=True)

    def _trim(self) -> None:
        """Oldest out first once the folder is over its limit."""
        files = sorted(((f.stat(), f) for f in self.folder.glob("*.glb")), key=lambda x: x[0].st_mtime)
        total = sum(stat.st_size for stat, _ in files)
        for stat, file in files[:-1]:
            if total <= self.max_bytes:
                break
            file.unlink(missing_ok=True)
            total -= stat.st_size
