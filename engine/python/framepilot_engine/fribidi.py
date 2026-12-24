"""FriBiDi: the library Pillow loads by name to shape text, and the bidi algorithm itself.

WHY this exists: Pillow's wheels look for FriBiDi with the platform's loader when their font module
is first imported, find none on a machine that never installed it, and then draw one glyph per
character (ADR 0210). The desktop app ships its own copy (``packaging/build_fribidi.py``); loading
it first, by path, makes Pillow's lookup by name resolve to it. That only works before Pillow's font
module is imported, so ``framepilot_engine/__init__.py`` does it.

Without a copy nothing fails: Pillow keeps its basic layout and :func:`library` is ``None``.
"""

from __future__ import annotations

import ctypes
import sys
from functools import cache
from pathlib import Path

#: Where ``packaging/build_fribidi.py`` puts the library; the frozen engine keeps the same place.
NATIVE_DIR = Path(__file__).resolve().parent / "native"

_BUNDLED_NAMES = {"darwin": "libfribidi.dylib", "win32": "fribidi.dll"}
#: A copy the machine already has, by the names Pillow itself asks for.
_SYSTEM_NAMES = {
    "darwin": ("libfribidi.dylib",),
    "win32": ("fribidi", "fribidi-0", "libfribidi-0"),
}
_LINUX_NAMES = ("libfribidi.so.0", "libfribidi.so")

#: ``FRIBIDI_PAR_ON``: take the paragraph's direction from its first strong letter, else LTR.
_DIRECTION_FROM_TEXT = 0x40


def bundled_library() -> Path:
    """Where this platform's own copy of FriBiDi lives, built or not."""
    return NATIVE_DIR / _BUNDLED_NAMES.get(sys.platform, "libfribidi.so")


@cache
def library() -> ctypes.CDLL | None:
    """FriBiDi, loaded into this process: the app's own copy, else the machine's, else ``None``."""
    names = _SYSTEM_NAMES.get(sys.platform, _LINUX_NAMES)
    for name in (str(bundled_library()), *names):
        try:
            loaded = ctypes.CDLL(name)
            loaded.fribidi_log2vis.restype = ctypes.c_int8
        except (OSError, AttributeError):
            continue
        return loaded
    return None


def embedding_levels(paragraph: str) -> tuple[int, list[int]] | None:
    """The bidi algorithm's reading of one paragraph (UAX #9): its base level and every character's.

    An even level reads left to right, an odd one right to left.

    :param paragraph: Text with no line break in it.
    :returns: ``(base, levels)``, or ``None`` when FriBiDi is not here or refuses the text.
    """
    loaded = library()
    if loaded is None or not paragraph:
        return None
    count = len(paragraph)
    characters = (ctypes.c_uint32 * count)(*map(ord, paragraph))
    base = ctypes.c_uint32(_DIRECTION_FROM_TEXT)
    levels = (ctypes.c_int8 * count)()
    if not loaded.fribidi_log2vis(
        characters, ctypes.c_int(count), ctypes.byref(base), None, None, None, levels
    ):
        return None
    return base.value & 1, list(levels)
