"""Make MoviePy's ``ffmpeg -i`` parser survive side-data lines it does not know.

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

Installed on import, and idempotent. The modules that open media through MoviePy
(``video_reader``, ``compiler``) import it, so no reader is built before it is in place.
"""

from __future__ import annotations

from moviepy.video.io.ffmpeg_reader import FFmpegInfosParser

_INSTALLED_FLAG = "_framepilot_side_data_safe"

#: MoviePy's own method, kept so a test can show the captured iPhone output still breaks it.
MOVIEPY_PARSE_METADATA_FIELD_VALUE = FFmpegInfosParser.parse_metadata_field_value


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


def install() -> None:
    """Patch ``FFmpegInfosParser.parse_metadata_field_value`` once per process."""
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
    setattr(FFmpegInfosParser, _INSTALLED_FLAG, True)


install()
