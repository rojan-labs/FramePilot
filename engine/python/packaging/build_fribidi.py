"""Build FriBiDi, the library Pillow needs to shape text, from its pinned release.

WHY: Pillow's wheels carry raqm and HarfBuzz but not FriBiDi (LGPL-2.1), which they load by name at
run time; without it they place one glyph per character and Hindi, Arabic and Thai export wrong
(ADR 0210). No wheel ships it, and a package manager's copy only runs on the build machine's OS
version, so the unmodified release is compiled here as a shared library of its own.

``framepilot_engine/fribidi.py`` loads the result from ``framepilot_engine/native/``, in a
checkout and in the frozen engine alike. ``apps/desktop/scripts/package-engine.mjs`` runs this; run
it once in a checkout to shape text there too::

    uv run python packaging/build_fribidi.py

Needs a C compiler (``cc``, or ``gcc`` on Windows). The release is checked against its hash.
"""

from __future__ import annotations

import hashlib
import io
import platform
import shutil
import subprocess
import sys
import tarfile
import tempfile
import urllib.request
from pathlib import Path

ENGINE_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ENGINE_DIR))

from framepilot_engine.fribidi import NATIVE_DIR, bundled_library  # noqa: E402

VERSION = "1.0.18"
INTERFACE_VERSION = 4
SHA256 = "1de5e8073d035388b71d0b2d452b1da1f8caeea8a7702997b401fe1b6250727f"
URL = f"https://github.com/fribidi/fribidi/releases/download/v{VERSION}/fribidi-{VERSION}.tar.xz"
DOWNLOAD_TIMEOUT_SECONDS = 60
#: The oldest macOS the desktop app runs on; without it the library needs the build machine's.
MACOS_TARGET = "11.0"
#: What the release's own ``configure`` finds on every platform the app ships for.
CONFIG_H = """\
#define HAVE_MEMMOVE 1
#define HAVE_MEMSET 1
#define HAVE_STDLIB_H 1
#define HAVE_STRDUP 1
#define HAVE_STRINGIZE 1
#define HAVE_STRING_H 1
#define STDC_HEADERS 1
"""


def _download() -> bytes:
    with urllib.request.urlopen(URL, timeout=DOWNLOAD_TIMEOUT_SECONDS) as response:
        archive = bytes(response.read())
    digest = hashlib.sha256(archive).hexdigest()
    if digest != SHA256:
        raise RuntimeError(f"{URL} hashes to {digest}, not the pinned {SHA256}.")
    return archive


def _write_config(source: Path) -> None:
    """The two headers ``configure`` would write."""
    major, minor, micro = VERSION.split(".")
    values = {
        "configure_input": "written by build_fribidi.py",
        "PACKAGE": "fribidi",
        "PACKAGE_NAME": "GNU FriBidi",
        "PACKAGE_BUGREPORT": "https://github.com/fribidi/fribidi/issues/new",
        "FRIBIDI_VERSION": VERSION,
        "FRIBIDI_MAJOR_VERSION": major,
        "FRIBIDI_MINOR_VERSION": minor,
        "FRIBIDI_MICRO_VERSION": micro,
        "FRIBIDI_INTERFACE_VERSION": str(INTERFACE_VERSION),
        "SIZEOF_INT": "4",
        "FRIBIDI_MSVC_BUILD_PLACEHOLDER": "",
    }
    header = (source / "lib" / "fribidi-config.h.in").read_text(encoding="utf-8")
    for name, value in values.items():
        header = header.replace(f"@{name}@", value)
    (source / "lib" / "fribidi-config.h").write_text(header, encoding="utf-8")
    (source / "config.h").write_text(CONFIG_H, encoding="utf-8")


def _compile_command(source: Path, output: Path) -> list[str]:
    sources = sorted(str(path) for path in (source / "lib").glob("*.c"))
    # Its warnings are upstream's to fix: the source is built as released.
    common = [
        "-O2",
        "-w",
        "-DHAVE_CONFIG_H",
        f"-I{source}",
        f"-I{source / 'lib'}",
        "-o",
        str(output),
    ]
    if sys.platform == "darwin":
        # Pillow asks for this exact name, and dyld answers with the copy already loaded under it.
        flags = [
            "-dynamiclib",
            "-arch",
            platform.machine(),
            f"-mmacosx-version-min={MACOS_TARGET}",
            "-install_name",
            f"@rpath/{output.name}",
        ]
        return ["cc", *flags, *common, *sources]
    if sys.platform == "win32":
        return ["gcc", "-shared", "-static-libgcc", "-DFRIBIDI_BUILD", *common, *sources]
    return ["cc", "-shared", "-fPIC", "-Wl,-soname,libfribidi.so.0", *common, *sources]


def build() -> Path:
    """Compile the pinned release into ``framepilot_engine/native/`` and return the library."""
    target = bundled_library()
    with tempfile.TemporaryDirectory() as work:
        with tarfile.open(fileobj=io.BytesIO(_download()), mode="r:xz") as archive:
            archive.extractall(work, filter="data")
        source = Path(work) / f"fribidi-{VERSION}"
        _write_config(source)
        built = Path(work) / target.name
        subprocess.run(_compile_command(source, built), check=True)
        NATIVE_DIR.mkdir(exist_ok=True)
        # Renamed into place: a running engine may have the old copy mapped.
        staged = target.with_suffix(".new")
        shutil.copyfile(built, staged)
        staged.replace(target)
        shutil.copyfile(source / "COPYING", NATIVE_DIR / "LICENSE-fribidi.txt")
    return target


if __name__ == "__main__":
    sys.stdout.write(f"build-fribidi: wrote {build()}\n")
