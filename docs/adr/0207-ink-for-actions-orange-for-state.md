# ADR 0207 — Ink for actions, orange for state: one accent across the editor

- **Status:** Proposed (awaiting maintainer review on its pull request)
- **Date:** 2026-12-20
- **Amends:** [ADR 0198](./0198-timeline-revamp-nle-skin.md) §4 (blue as the timeline's tool colour)
  and the 2026-07 web-editor accent move to blue (UI reference clone). Builds on
  [ADR 0054](./0054-timeline-toolbar-reorg-and-orange-rebrand.md) (the orange brand accent).
- **Asked for by:** maintainer, 2026-12-20: a design-eng UI overhaul "covering every bits and
  pieces of UI and making it premium", done aggressively.

## Context

The editor painted three accents at once:

- brand orange for engaged tools, the activity-rail marker and the playhead;
- the shared blue `--accent` for primary buttons (Export), switches, the timecode and many
  selected states in the dark theme;
- a third blue in the timeline skin (`--tls-tool`) for engaged timeline tools, snap guides and
  focus, and a fourth (`#0066ff`) for the program monitor's transform box.

The light theme had already settled on near-black primary actions and orange state, so the two
themes disagreed on what colour means. Several hues that each "mean selected" is the most
recognisable sign of unconsidered UI, and the blue state colours sat on top of blue video clips,
where a blue selection ring is nearly invisible.

## Decision

One rule in both themes:

- **Ink for actions.** Primary buttons (Export, Continue editing, Create) and the play key are
  the theme's ink: near-black on light, near-white on dark (`--accent`).
- **Orange for state.** Anything that says "this is on" or "this is now" is the brand orange:
  switches, focus rings, engaged tools (toolbar and timeline skin), the current timecode, the
  playhead and text selection.
- Blue remains where it is content (the video clip kind colour) and in one deliberate
  exception: on-canvas selection in the program monitor (the transform box and mask-picking
  hovers) keeps the maintainer's selection blue `#0066ff` (spec of 2026-09-28, pinned by the
  P3 preview e2e), the convention design tools use for a bounding box over pictures.

The rule is applied in `apps/web-editor/src/premium.css`, which loads last, by redefining
tokens (`--accent`, `--focus-ring`, `--tls-tool`) rather than restyling
components, so every existing rule that reads those tokens follows without being edited.

## Consequences

- Dark and light themes now look like the same product.
- `--accent` no longer implies "blue" anywhere; code that used it for a tint over footage
  (the hovered-object mask tint) now names the selection blue explicitly.
- ADR 0198's split "white = selected, blue = tool" becomes "white/ink = selected, orange = tool".
  Snap guides, marquee and drop targets in the timeline are orange.
- Reverting is a token change in one file.
