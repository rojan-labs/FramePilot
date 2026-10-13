# ADR 0202 — Creative choices come from described catalogues

- **Status:** Accepted
- **Date:** 2026-10-13
- **Amends:** ADR 0200 (the contract's judgment section, the text tools' surface).
- **Relates to:** ADR 0199 (the model decides, the harness informs), ADR 0197 (lockups),
  ADR 0194/0195 (text overlay typography).
- **Decided by:** the maintainer, 2026-10-13: "the AI is not being creative on choosing the best
  things like for typography … everytime using the same one … lets not make ai that
  constrained, it should be capable of thinking creatively itself".

## Context

A Nike launch brief on the desktop app came back with all 17 text overlays in Barlow Condensed
800 and no transitions, although the brief asked for them. The run never called
`discover_text_overlay_styles` and never loaded the `text-overlays` or `motion-design` skill.
The audit found why the model fell back on the face it already knew:

- `add_text_layer.fontFamily` was an enum of 92 names. The font catalog recorded each face's
  category, weights and scripts, and nothing about what it looks like or suits. A name is not
  something a model can choose by, so it chose the one it remembered.
- The style listing gave each style a look line (font, colour, size, place) and no purpose.
  "Documentary" or "playful" matched nothing.
- `text-overlays` capped choice ("at most two typefaces", "not a different look for each title")
  without saying how to choose. `motion-design` and `color-grading` had the same gap: no step
  that picks a motion language or a look for this piece; `cinematic` read as the default.
- The contract put the open brief in the same sentence as "mention it rather than changing it",
  and said "No reason, no cut — and no zoom, effect or transition either" and "A straight cut is
  the default". Together they read as caution everywhere, and a brief asking for transitions got
  none.

## Decision

1. **Describe what is chosen from.** Every bundled font has a `character` (classification,
   feel, the work it suits) and `pairsWith` (one or two catalog families). Every designed text
   style has a `useFor` (what it is for, how it feels). The words are written for each face, and
   drift tests keep every entry described, distinct, and paired only with bundled families.
2. **Show it where the decision is made.** `discover_text_overlay_styles` shows each style's
   purpose beside its look and searches both. A `fonts` argument (`all` or a font category)
   lists the faces with character, pairings and weights; `fonts` alone returns only the faces,
   so the full 92 reach the model only when asked. Without it, one digest line says they can be
   read. `add_text_layer`'s `fontFamily` stays an enum (ADR 0200's enum-by-reference rule) and
   its description points at the listing.
3. **Skills teach how to choose.** `text-overlays` opens with choosing the type for the piece
   (register from brief and footage, browse the described faces, pick one or two that fit, say
   why) and pairing with intent; the two-typeface cap becomes a pairing rule. `motion-design`
   chooses a motion language per piece and says when presets or keyframes fit. `color-grading`
   chooses the look from the picture and the brief. `cut-and-transition-grammar` says a brief
   that asks for transitions has given them their reason. The craft rules (hold time, safe area,
   contrast, one style per role) stay.
4. **The contract invites, it does not gate.** The open brief has its own sentence: make the
   choices an editor with taste would, not the safest, and say what you chose and why. Tools and
   skills says choices of look come from browsing the catalogues and the skill, not memory.
   Editing judgment keeps Dmytryk's rule, and a request for transitions or effects is their
   reason.

No gate, no forced turn, no keyword router and no brief-to-font rule (ADR 0199): the model still
decides; it now has the words to decide with.

## Consequences

- +97 estimated tokens per request (system 2519 → 2606, skills manifest 1873 → 1883, from the
  golden manifests), still under the contract's 2,609-token ceiling. A full `fonts: "all"`
  listing is about 3k tokens and is only paid when asked for; one category is a quarter of it.
- The descriptions are authored, not measured, so a new font or style needs its words written.
  The drift tests fail until it has them.
- Not measured: whether runs now vary their type. That needs a live agent run on the Nike
  project, which this change did not include.
