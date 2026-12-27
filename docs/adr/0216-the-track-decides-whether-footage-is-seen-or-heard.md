# ADR 0216: The track decides whether footage is seen or heard

- **Status:** Accepted
- **Date:** 2026-12-27
- **Amends:** ADR 0032. A layer still takes any clip, but `Track.type` is no longer only a label for
  footage: on an `audio` track a video plays its sound and shows nothing.

## Context

An editor plays the sound of a place under other pictures and starts a line before its speaker is
seen. Two recorded runs tried to. One put a film on an audio track beside the same film on picture and
was refused for showing the same frames twice. The other put nature footage on an audio track, where
it was cropped to fill the frame and moved to a picture track in front of the edit. A clip's kind came
from its file alone, so a video was picture wherever it was put.

## Decision

1. **One rule, asked with the track.** `clipRenderKind(assetId, assetKind, trackType)` and its twin
   `clip_render_kind` call a video on an audio track `audio`. The export, the preview, the validators,
   the checks and the tools already asked this function; they now pass the track.
2. **Old projects keep their picture.** Version 28 drew such a clip, so the v29 migration turns an audio
   track that holds footage into a video track, in the timeline and in the undo history.
3. **Separating sound is composed from operations that exist.** `separate_sound_edit` adds the sound
   clip, copies the level, fades and processing to it, and mutes the picture. Undo is the inverse of
   the same patch. No link between the two clips is stored: they are in step because they start and
   read at the same offset, and `trim_clip` on either is a J or L cut.
4. **J and L cuts separate first when they have to,** in the same patch, and take the shot's clip id,
   because an agent run has no selection.
5. **Speech is edited where it is heard.** Fillers and silences are found in the clips that are heard
   and cut from every track in step with them. A muted picture's words are nobody's.

## Consequences

- A file with no sound is refused on an audio track. The same sound twice at the same moment is still
  refused, a picture clip that is playing it included, and the refusal names the separating move.
- `SCHEMA_VERSION` is 29. The app and its sidecar must be updated together, as with any version.
- Moving one of the two clips alone puts them out of step. A stored link was left out: nothing in the
  brief needs it, and it would have to be kept through every operation.
- The timeline has no menu action to separate sound. Dropping a video on an empty audio track plays
  its sound.
