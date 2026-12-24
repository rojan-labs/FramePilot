# ADR 0210: Complex scripts are shaped in the export, with a bundled FriBiDi

- **Status:** Accepted
- **Date:** 2026-12-25
- **Issue:** #172
- **Builds on:** [ADR 0197](./0197-text-overlay-lockups.md) and
  [ADR 0199](./0199-the-model-decides-the-harness-informs.md)

## Context

The engine placed one glyph per character, left to right. The preview is a browser and shapes text.
So Hindi, Arabic, Hebrew and Thai looked right in the editor and wrong in the exported file: vowel
signs beside the wrong letter, Arabic letters unjoined and in reverse order, tone marks on top of
each other. No font or style fixed it. The app only warned.

Pillow can shape text with raqm, which needs three libraries. Its wheels carry two of them:

| Library  | Licence           | In Pillow 13 wheels                      |
| -------- | ----------------- | ---------------------------------------- |
| HarfBuzz | MIT               | yes                                      |
| raqm     | MIT               | yes, statically linked                   |
| FriBiDi  | LGPL-2.1-or-later | no, looked up by name when Pillow starts |

`features.check("raqm")` was therefore false in the shipped engine and in a Mac checkout. It was true
on Linux CI, whose image has a system FriBiDi.

## Decision

**Bundle FriBiDi and use Pillow's own shaping.** No Python package is added. `uharfbuzz` would have
meant a new package and a text drawer of our own next to Pillow's.

**Build it from the pinned release.** `engine/python/packaging/build_fribidi.py` downloads FriBiDi
1.0.18, checks its SHA-256 and compiles it, unmodified, as a shared library. A Homebrew copy does not
work: it needs the build machine's macOS version, and its install name is not one Pillow asks for.
The library sits in `framepilot_engine/native/` with its licence text beside it. It is loaded at run
time and can be replaced with a compatible build, which is what the LGPL asks for.
`framepilot_engine/fribidi.py` loads it before Pillow's font module, so Pillow finds it.

**Shape only the text that needs it.** `needs_shaping` picks it, and everything else is opened in
basic layout explicitly. Shaping everything would kern Latin and join "fi", so every existing
project would change width, and the glyph-by-glyph title fit would stop matching. It also ends a
difference between machines: a Pillow with FriBiDi used to lay Latin out differently from one
without. The rule is the export warning's rule (`export-text-shaping.ts`). One vector file holds the
two together: `tests/fixtures/text-shaping/vectors.json`.

**Order whole lines, not only words.** Each authored line is a paragraph that takes its direction
from its first letter, as `unicode-bidi: plaintext` does in the preview. FriBiDi gives the
levels, and words are ordered by them after wrapping. An English name or a number inside an Arabic
sentence keeps its own order. Karaoke fills and typewriter reveals start from the right.

**Keep letters joined.** Letter spacing goes between letters with their marks, never inside one, and
never between Arabic letters. CSS has the same rule.

**Measure what is drawn.** Wrapping, fit, chips and legibility use the shaped widths. The assistant's
estimate no longer counts a mark above or below a letter as a letter.

**Work without it.** An engine with no FriBiDi draws as before and never fails an export. It says so
as `shapesText` on `GET /health` and in the caption legibility answer. The Export dialog and the
assistant warn unless the engine says it shapes text.

## Consequences

- 858 rasters and measurements of Latin, Vietnamese, Cyrillic, Greek and Chinese text, over fonts,
  highlights, spacing and reveals, are byte-identical before and after.
- Existing projects with complex scripts change: lines are narrower or wider, and can wrap at
  another word.
- Building the desktop engine now needs a C compiler and a download. A frozen engine that cannot
  shape fails CI and the release (`framepilot check-text-shaping`), because nothing else would notice.
- A checkout shapes text after `pnpm engine:fribidi`. Without it the shaping tests are skipped and
  the warning shows.
- Fonts are unchanged. Bengali has no bundled font, so it is still drawn as boxes, and the
  assistant still says so.

## Known limits

- A word is one box. Punctuation at the end of an English phrase inside an Arabic sentence stays with
  the phrase's last word.
- In the preview, a caption word that is scaled by its highlight is a box of its own to the browser. In
  a line that mixes directions it can change places for as long as it is highlighted. The export
  does not do this.
- Languages written without spaces, such as Thai, still wrap only at spaces.
