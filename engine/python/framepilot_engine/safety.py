"""Path-sandbox primitives.

WHY: FramePilot is local-first and the AI/agent layer can request file
operations. Per **PRD §18.1 (Local file safety)** and **§18.2 (Agent safety)**,
all file access MUST be sandboxed to the project directory and MUST prevent path
traversal. This module is a real security primitive (not a stub): every file
operation in the engine should resolve user/agent-supplied paths through
:func:`resolve_within` before touching disk.
"""

from __future__ import annotations

import os
from pathlib import Path


class PathTraversalError(Exception):
    """Raised when a candidate path escapes its sandbox base directory.

    This includes ``..`` traversal, absolute paths pointing outside the base,
    symlink targets that resolve outside the base, and a NUL byte (which no file
    name can hold).
    """


def resolve_within(base: Path, candidate: str) -> Path:
    """Resolve ``candidate`` and guarantee it stays inside ``base``.

    The returned path is fully resolved (symlinks and ``..`` collapsed). If the
    resolved path is not ``base`` itself or a descendant of it, this raises
    :class:`PathTraversalError`.

    Examples::

        >>> base = Path("/projects/demo").resolve()
        >>> resolve_within(base, "assets/clip.mp4")  # doctest: +SKIP
        PosixPath('/projects/demo/assets/clip.mp4')

        >>> resolve_within(base, "../secret.key")  # doctest: +SKIP
        Traceback (most recent call last):
            ...
        framepilot_engine.safety.PathTraversalError: ...

    WHY this exact shape (``os.path.realpath`` + one ``startswith`` on the value
    that is returned): it is the containment idiom static analysis (CodeQL's
    ``py/path-injection``) recognises as a sanitiser, so the routes that funnel
    through here are seen as checked instead of each needing its own suppression.
    ``Path.resolve()`` + ``base not in path.parents`` is equally correct at runtime
    (on Python 3.13 ``Path.resolve`` IS ``os.path.realpath``) but is not
    recognised. The trailing separator on both sides makes "inside or equal to the
    root" a single prefix test and rules out the sibling-prefix bug (``/projects``
    vs ``/projects-evil``): never compare against a bare root. The test is
    case-sensitive; on Windows ``realpath`` returns the on-disk case of every
    existing component, so a candidate spelled in another case still carries the
    root's exact prefix.

    :param base: The sandbox root directory. Resolved before comparison.
    :param candidate: A relative or absolute path supplied by a caller, the
        user, or the agent. Untrusted input.
    :returns: The resolved, sandbox-checked absolute path.
    :raises PathTraversalError: If the candidate escapes ``base`` or holds a NUL byte.
    """
    if "\x00" in candidate:
        raise PathTraversalError(
            "Path contains a NUL byte, which no file name can hold. Remove it and send "
            "the path again."
        )
    # ``os.path`` on purpose (not ``Path /``): the string idiom is what the analyser
    # models; see the docstring. ``join(x, "")`` appends exactly one separator.
    root = os.path.realpath(base)
    root_prefix = os.path.join(root, "")  # noqa: PTH118
    # ``candidate`` may be absolute; joining honours that, which is exactly why
    # containment is re-checked after resolving.
    real_candidate = os.path.realpath(os.path.join(root, candidate))  # noqa: PTH118
    resolved = os.path.join(real_candidate, "")  # noqa: PTH118
    if not resolved.startswith(root_prefix):
        raise PathTraversalError(
            f"Path escapes sandbox. This engine instance is configured for projects "
            f"root base={root}, candidate={candidate!r} resolved={real_candidate}. "
            "If this path is expected to be valid, this sidecar may have been started "
            "for a different projects root — check which sidecar/port is handling the "
            "request."
        )
    # ``Path`` drops the trailing separator the check needed.
    return Path(resolved)


#: Extensions a LINKED media file may carry (ADR 0201). The bin imports video, audio
#: and image files by linking the user's original into the project's media folder;
#: :func:`resolve_media_within` admits such a link only when its target ends in one
#: of these. Mirrored by ``LINKABLE_MEDIA_EXTENSIONS`` in
#: ``packages/shared-types/src/safety.ts`` (a test there keeps the two equal).
LINKABLE_MEDIA_EXTENSIONS = frozenset(
    {
        # video
        ".mp4", ".m4v", ".mov", ".qt", ".webm", ".mkv", ".avi", ".mxf", ".mts", ".m2ts",
        ".ts", ".3gp", ".mpg", ".mpeg", ".wmv", ".flv",
        # audio
        ".wav", ".mp3", ".m4a", ".aac", ".ogg", ".oga", ".opus", ".flac", ".aif", ".aiff",
        ".caf", ".wma",
        # image
        ".png", ".jpg", ".jpeg", ".gif", ".webp", ".heic", ".heif", ".tif", ".tiff", ".bmp",
        ".avif",
    }
)  # fmt: skip


def resolve_media_within(base: Path, candidate: str) -> Path:
    """Resolve a media path for READING, admitting a linked original (ADR 0201).

    Identical to :func:`resolve_within` except for one shape: a symlink whose own
    directory lies inside ``base`` and whose target is a media file
    (:data:`LINKABLE_MEDIA_EXTENSIONS`) anywhere on disk. That is what an imported
    clip IS when the editor links the user's footage in place instead of copying
    it, so every route that only reads a clip's bytes goes through here.

    WHY reads only: a write through such a link lands on the user's original
    footage. Output paths keep :func:`resolve_within`, which still rejects the
    link, so no render, matte or proxy can ever be written onto a source file.

    WHY the extension rule on the TARGET: a shared project folder can carry a
    planted link (``clip.mp4 -> ~/.ssh/id_rsa``); hosted transcription and
    indexing upload a clip's bytes. Requiring a media target keeps a link from
    reaching anything but media.

    A dangling link (the original moved) resolves too: callers then see a path
    that does not exist, which is the offline state, not a sandbox escape.

    :returns: The in-sandbox path of the link itself (its parent resolved), so
        derived-media keys computed from it stay stable when the link is
        repointed. A non-link path returns exactly what :func:`resolve_within` does.
    :raises PathTraversalError: For every candidate :func:`resolve_within`
        rejects that is not such a link.
    """
    try:
        return resolve_within(base, candidate)
    except PathTraversalError:
        if "\x00" in candidate:
            raise
        linked = _linked_media_path(base, candidate)
        if linked is None:
            raise
        return linked


def _linked_media_path(base: Path, candidate: str) -> Path | None:
    """The in-sandbox link ``candidate`` names, when it is an admissible media link."""
    root_prefix = os.path.join(os.path.realpath(base), "")  # noqa: PTH118
    lexical = os.path.normpath(os.path.join(os.path.realpath(base), candidate))  # noqa: PTH118
    parent = os.path.realpath(os.path.dirname(lexical))  # noqa: PTH120
    if not os.path.join(parent, "").startswith(root_prefix):  # noqa: PTH118
        return None
    link = os.path.join(parent, os.path.basename(lexical))  # noqa: PTH118, PTH119
    if not os.path.islink(link):  # noqa: PTH114
        return None
    target = os.path.realpath(link)
    if os.path.splitext(target)[1].lower() not in LINKABLE_MEDIA_EXTENSIONS:  # noqa: PTH122
        return None
    if os.path.lexists(target) and not os.path.isfile(target):  # noqa: PTH113
        return None
    return Path(link)
