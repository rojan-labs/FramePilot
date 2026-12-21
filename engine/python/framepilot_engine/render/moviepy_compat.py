"""Make MoviePy's ``ffmpeg -i`` parser survive output it does not handle (side data, one chapter).

WHY: every iPhone 15/16 Pro HDR clip failed to open in MoviePy, so it could not be exported,
and nothing could look at a frame of it ("Could not compile the timeline for a frame: Error
passing `ffmpeg -i` command output"). The cause is in MoviePy 2.x's
``FFmpegInfosParser``, not in the footage:

- ffmpeg prints the clip's side data under its video stream, as MoviePy runs it:
  ``displaymatrix: rotation of -90.00 degrees``, then
  ``Ambient Viewing Environment, ambient_illuminance=314.000000, …``.
- MoviePy casts ``displaymatrix`` to a float (the rotation).
- The next line has no ``:``, so ``parse_metadata_field_value`` returns ``("", "")``, which
  the parser reads as "the previous value continues". It then runs ``float + "\\n" + str``
  and raises ``TypeError``, which ``ffmpeg_parse_infos`` reports as the error above.

The fix keeps MoviePy's behaviour for every line it handles today, and changes only the case
that crashes. A line with NO colon at all is never the continuation of a multi-line value
(ffmpeg prints those as ``<padding>: more text``). It is a side-data entry of its own, so it
becomes its own field: ``Ambient Viewing Environment`` → ``ambient_illuminance=…``. Rotation,
duration, fps and the streams are parsed exactly as before.

A second crash in the same parser: a file whose input has exactly ONE chapter. Logic Pro
writes one ("Chapter #0:0 … title: Tempo: 140.0") into every bounced WAV, so the music for
the coffee ad could not be exported. ``parse`` creates an input's chapter list only when a
SECOND chapter starts, then appends the last chapter to that list at the next ``Stream`` line,
so a single chapter raises ``IndexError`` ("list index out of range"). Fixed upstream only by a
parser rewrite on master; 2.2.1, the latest release, still has it. Nothing in FramePilot reads
MoviePy's chapters, so the chapter block is left out of the text MoviePy parses, and the
duration, streams and metadata parse exactly as before.

A third gap, in what the parser reads rather than where it crashes: ffmpeg 9 (the build
imageio-ffmpeg 0.8 bundles, which the export runs) prints the display matrix as a side-data
entry, ``Side data:`` then ``Display Matrix: rotation of -90.00 degrees``. MoviePy 2.x reads
rotation only from a field named ``rotate`` or ``displaymatrix``, so it found none: a
quarter-turned clip (any portrait phone video) kept its stored size, and the export stretched
the upright picture into the stored frame. ``Display Matrix`` is read as ``displaymatrix``, so
the rotation is the same number ffmpeg 7 and 8 gave.

Installed on import, and idempotent. The modules that open media through MoviePy
(``video_reader``, ``compiler``) import it, so no reader is built before it is in place.
"""

from __future__ import annotations

from moviepy.video.io.ffmpeg_reader import FFmpegInfosParser

_INSTALLED_FLAG = "_framepilot_side_data_safe"

#: MoviePy's own method, kept so a test can show the captured iPhone output still breaks it.
MOVIEPY_PARSE_METADATA_FIELD_VALUE = FFmpegInfosParser.parse_metadata_field_value
#: MoviePy's own ``parse``, kept so a test can show a one-chapter file still breaks it.
MOVIEPY_PARSE = FFmpegInfosParser.parse

#: MoviePy's own casting, kept so a test can show ffmpeg 9's rotation is lost without the patch.
MOVIEPY_VIDEO_METADATA_TYPE_CASTING = FFmpegInfosParser.video_metadata_type_casting

#: ffmpeg 9's name for the display-matrix side data; ffmpeg 7 and 8 print ``displaymatrix``.
FFMPEG9_DISPLAY_MATRIX_FIELD = "Display Matrix"

#: ffmpeg indents an input's sections by two spaces and their contents by four or more.
_SECTION_INDENT = 2


def split_side_data_line(line: str) -> tuple[str, str] | None:
    """The field and value of a side-data line that has no colon, or ``None``.

    ``"Ambient Viewing Environment, ambient_illuminance=314.0"`` →
    ``("Ambient Viewing Environment", "ambient_illuminance=314.0")``. A line with a colon is
    MoviePy's to parse (``None``); so is a blank line.
    """
    text = line.strip()
    if text == "" or ":" in text:
        return None
    field, _, value = text.partition(",")
    return field.strip(), value.strip()


def without_chapters(infos: str) -> str:
    """``ffmpeg -i`` output with every input's ``Chapters:`` section left out.

    The section is the ``  Chapters:`` line and the lines indented deeper than it that
    follow (``    Chapter #0:0: …`` and its metadata). Every other line is kept as it is.
    """
    kept: list[str] = []
    in_chapters = False
    for line in infos.splitlines():
        indent = len(line) - len(line.lstrip(" "))
        if line.strip() == "Chapters:" and indent == _SECTION_INDENT:
            in_chapters = True
            continue
        if in_chapters and indent > _SECTION_INDENT:
            continue
        in_chapters = False
        kept.append(line)
    return "\n".join(kept)


def install() -> None:
    """Patch ``FFmpegInfosParser`` (side data, one chapter, ffmpeg 9 rotation) once per process."""
    if getattr(FFmpegInfosParser, _INSTALLED_FLAG, False):
        return
    original = MOVIEPY_PARSE_METADATA_FIELD_VALUE

    def parse_metadata_field_value(self: FFmpegInfosParser, line: str) -> tuple[str, str]:
        side_data = split_side_data_line(line)
        if side_data is not None:
            return side_data
        result: tuple[str, str] = original(self, line)
        return result

    FFmpegInfosParser.parse_metadata_field_value = parse_metadata_field_value

    original_parse = MOVIEPY_PARSE

    def parse(self: FFmpegInfosParser) -> dict[str, object]:
        self.infos = without_chapters(self.infos)
        result: dict[str, object] = original_parse(self)
        return result

    FFmpegInfosParser.parse = parse

    original_casting = MOVIEPY_VIDEO_METADATA_TYPE_CASTING

    def video_metadata_type_casting(
        self: FFmpegInfosParser, field: str, value: str
    ) -> tuple[str, object]:
        # `parse` sets `video_rotation` from a field named `displaymatrix` after this cast.
        if field == FFMPEG9_DISPLAY_MATRIX_FIELD:
            field = "displaymatrix"
        result: tuple[str, object] = original_casting(self, field, value)
        return result

    FFmpegInfosParser.video_metadata_type_casting = video_metadata_type_casting
    setattr(FFmpegInfosParser, _INSTALLED_FLAG, True)


install()
