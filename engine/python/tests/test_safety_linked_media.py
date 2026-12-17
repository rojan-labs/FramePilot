"""The read-only media resolver that admits a linked original (ADR 0201)."""

from __future__ import annotations

from pathlib import Path

import pytest

from framepilot_engine.safety import (
    PathTraversalError,
    resolve_media_within,
    resolve_within,
)


@pytest.fixture
def layout(tmp_path: Path) -> tuple[Path, Path]:
    """A projects root with a media folder, and a footage folder outside it."""
    root = tmp_path / "projects"
    (root / "media" / "p1").mkdir(parents=True)
    footage = tmp_path / "footage"
    footage.mkdir()
    return root, footage


def test_a_link_to_media_outside_the_root_resolves_to_the_link(layout: tuple[Path, Path]) -> None:
    root, footage = layout
    original = footage / "A001.mov"
    original.write_bytes(b"clip")
    (root / "media" / "p1" / "A001.mov").symlink_to(original)

    resolved = resolve_media_within(root, "media/p1/A001.mov")

    assert resolved == root.resolve() / "media" / "p1" / "A001.mov"
    assert resolved.read_bytes() == b"clip"


def test_the_strict_resolver_still_refuses_the_link(layout: tuple[Path, Path]) -> None:
    """Writes keep `resolve_within`: nothing may be written through a link onto footage."""
    root, footage = layout
    (footage / "A001.mov").write_bytes(b"clip")
    (root / "media" / "p1" / "A001.mov").symlink_to(footage / "A001.mov")

    with pytest.raises(PathTraversalError):
        resolve_within(root, "media/p1/A001.mov")


def test_a_dangling_link_resolves_and_reads_as_missing(layout: tuple[Path, Path]) -> None:
    """The original moved: that is the offline state, not a sandbox escape."""
    root, footage = layout
    (root / "media" / "p1" / "A001.mov").symlink_to(footage / "moved-away.mov")

    resolved = resolve_media_within(root, "media/p1/A001.mov")

    assert resolved.is_symlink()
    assert not resolved.exists()


def test_a_link_to_a_non_media_file_is_refused(layout: tuple[Path, Path]) -> None:
    root, footage = layout
    secret = footage / "id_rsa"
    secret.write_text("key")
    (root / "media" / "p1" / "clip.mp4").symlink_to(secret)

    with pytest.raises(PathTraversalError):
        resolve_media_within(root, "media/p1/clip.mp4")


def test_a_link_to_a_directory_is_refused(layout: tuple[Path, Path]) -> None:
    root, footage = layout
    folder = footage / "card.mp4"
    folder.mkdir()
    (root / "media" / "p1" / "clip.mp4").symlink_to(folder)

    with pytest.raises(PathTraversalError):
        resolve_media_within(root, "media/p1/clip.mp4")


def test_a_linked_directory_on_the_way_is_refused(layout: tuple[Path, Path]) -> None:
    """Only the last component may be a link; a linked folder would expose all of it."""
    root, footage = layout
    (footage / "clip.mp4").write_bytes(b"clip")
    (root / "media" / "p1" / "card").symlink_to(footage, target_is_directory=True)

    with pytest.raises(PathTraversalError):
        resolve_media_within(root, "media/p1/card/clip.mp4")


def test_traversal_and_absolute_escapes_are_still_refused(layout: tuple[Path, Path]) -> None:
    root, footage = layout
    (footage / "clip.mp4").write_bytes(b"clip")

    with pytest.raises(PathTraversalError):
        resolve_media_within(root, "../footage/clip.mp4")
    with pytest.raises(PathTraversalError):
        resolve_media_within(root, str(footage / "clip.mp4"))
    with pytest.raises(PathTraversalError):
        resolve_media_within(root, "media/p1/clip\x00.mp4")


def test_a_plain_file_resolves_exactly_as_the_strict_resolver_does(
    layout: tuple[Path, Path],
) -> None:
    root, _ = layout
    (root / "media" / "p1" / "copy.mp4").write_bytes(b"clip")

    assert resolve_media_within(root, "media/p1/copy.mp4") == resolve_within(
        root, "media/p1/copy.mp4"
    )
