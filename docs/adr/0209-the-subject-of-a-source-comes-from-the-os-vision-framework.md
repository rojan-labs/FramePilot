# ADR 0209 — The subject of a source comes from the OS Vision framework, and aims default crops

- **Status:** Accepted
- **Date:** 2026-12-25
- **Builds on:** [ADR 0175](./0175-perception-is-a-compiled-shot-ledger.md) (the shot ledger),
  [ADR 0182](./0182-fast-background-removal-uses-the-os-vision-framework.md) (the native helper) and
  [ADR 0199](./0199-the-model-decides-the-harness-informs.md) (the model decides)

## Context

A 9:16 crop keeps less than a third of a 16:9 frame. `add_clip` and `add_clips` wrote the centre one
on every landscape source, and nothing in a run knew where the subject was. Four finished travel
reels each kept every crop centred: a motorbike with the rider cut at the edge, a plane's wing
reduced to its tip, hikers half out of the frame. The self-check could not say so either.

## Decision

**Ask macOS.** The helper that already serves fast background removal answers one more request:
the bounding boxes of the foreground instances in a frame
(`VNGenerateForegroundInstanceMaskRequest`, macOS 14 or newer). No new package, no model download.

Compared on 54 frames of the travel footage:

| Source of a box                                | Result                                                                               |
| ---------------------------------------------- | ------------------------------------------------------------------------------------ |
| Attention saliency                             | A box over most of every frame, landscapes included                                  |
| Objectness saliency, people and face detectors | Miss the wing and hikers seen from behind; fire on clouds and signs                  |
| Foreground instances                           | Finds rider, wing, airliner and hikers; empty on the landscapes; about 20 ms a frame |

**Measure once per source.** The picture-area pass already decodes frames spread over the source, and
the same frames are looked at. Long sources get a few more. The result is one
`analysis_results` row (`subject-track`), returned as `subjectTrack` on the asset digest. The project
schema is unchanged.

**Never guess.** A position is claimed only when a subject is in most of the looks at the stretch a
clip plays, without borrowing across a cut in the source. "Not measured" and "nobody there" are kept
apart, and both leave the crop centred.

**The default crop is aimed; an explicit crop is never touched.** The window keeps its size and
moves. A subject that fits is centred. One that runs off the picture is held by the end that is in
it. One wider than the window moves the crop only as far as it must, because its box says where it
ends and not which part matters. The tool result says what each crop was aimed at.

**Tell the model, then check.** Source lists, clip rows and `get_clip` carry the position. The
`subject_framing` check warns when the frame edge cuts a measured subject, and names the crop or the
pan that holds it. Nothing is gated and nothing is re-cropped behind the model's back.

**Ship the helper with the engine.** The desktop build stages it beside the engine and passes it as
`FRAMEPILOT_VISION_HELPER`.

## Cost

18 clips of 5 to 24 s, on an M1 Pro under load: 9.5 s for all subjects, against 79.5 s for the
picture-area pass whose frames it shares.

## Consequences

- Windows, Linux and macOS 13 measure no subjects. Crops stay centred there and the result says so.
- "Subject" means what stands out from the background. It can be a car's window frame or a service
  truck fused to a plane. The model still has to look at a shot whose subject is something else.
- The looks are seconds apart. They aim a crop; they do not drive a moving window.
  `reframe_to_subject` stays the way to follow an unpredictable subject.
