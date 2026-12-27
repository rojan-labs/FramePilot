---
name: audio-polish
description: Sound and mix. Make the voice clear, balance or duck music under speech, add fades, EQ and compression, hit a loudness target (LUFS, true peak), add background music or sound effects. Explains adjust_audio, professional_audio, measure_loudness, search_music and add_music.
tools: [get_timeline_summary, get_clips, get_clip, list_assets, adjust_audio, professional_audio, set_track_flags, measure_loudness, analyze_silence, search_music, add_music, add_clip, detect_beats]
---

# Audio polish

The mix: a clear voice, music and effects that support it, clean joins and a measured delivery level. Cutting pauses and filler is `silence-and-filler-cutting`; cutting picture to a track is `beat-synced-editing`. These are defaults for what the request leaves open; what the editor specifies wins.

## Decide

- **Dialogue first.** Level-match the voice across clips and takes before touching music, because every other level is judged against it.
- **Judge music against speech as a loudness difference, not by peak meters.** A working floor is music about 10 LU under the voice and ambience about 15 LU under. Lay listeners prefer a little more, so aim for 10 to 14 LU.
- **Starting levels.** Under continuous speech a bed gain near -18 dB is a common start. Where music also plays alone, duck it 12 to 18 dB under the voice. Then measure.
- **Delivery loudness by destination.** Social and web video take -14 to -16 LUFS integrated with true peak at or below -1 dBTP, the usual social target. Podcast audio takes -16 LUFS, EU broadcast -23 LUFS.
- **Every audio join gets a short fade**, because a hard cut clicks. Use 1 to 2 frames on dialogue (longer dulls consonants) and 1 to 2 s on music in and out.
- **Keep sound continuous.** A hole between clips is digital silence and reads as a dropout, and unbroken sound hides a picture cut. Carry room tone, ambience or a bed across every join.
- **Music.** Prefer instrumental under speech, because lyrics compete with words. Edit music on phrase or bar boundaries with a 1 to 2 s blend. Raise it only in gaps of a couple of seconds or more.
- **Sound effects sparingly.** One hit per major reveal, a soft whoosh on a real transition, never over a word.
- **Speech cleanup starts.** High-pass near 70 to 80 Hz. Compress about 3:1 at -18 dB, 20 ms attack, 250 ms release.

## Do

- `adjust_audio` sets one flat `gainDb`, absolute (0 is unchanged), on one clip by `clipId`, every clip of a track by `trackId` (a tiled bed is one call), or several with a gain each in `clips`. It rewrites the clip's level settings: a fade, mute, normalize or duck already on the clip is dropped, while EQ, compression and a gain ride are kept. So set flat gains first, then duck and fade. Later level changes go through `professional_audio` `level`, which keeps them.
- `professional_audio` takes `clipIds` (from `get_clips`, up to 200) and one `intent` per call:
  - `level` takes `gainDb`, `fadeInFrames`, `fadeOutFrames` (project frames), `fadeCurve` (`linear`, `equal-power`, `smooth`), `muted`, `normalize` (a peak, not loudness). One call fades every dialogue clip. Blend two music pieces on separate tracks with `equal-power`.
  - `automate_gain` takes `automationPoints` of `{frame, gainDb, easing}` in clip-relative frames, at least two, frames increasing. The lane replaces the static gain, so author one or the other.
  - `eq` takes `eqBands` and replaces the whole curve. Pass filters take no `gainDb`.
  - `compress` takes `dynamics` (`thresholdDb`, `ratio`, `attackMs`, `releaseMs`, optional `makeupGainDb`).
  - `duck_roles` takes `bedRole`, `sidechainRole` and `reductionDb` (positive dB, default 12). `duck_selection` uses the editor's selection instead.
- Roles are labels you set with `set_track_flags` `role` (`dialogue`, `music`, `sfx`), never read from track or file names. A video track takes a role when its clips carry the sound (camera voice, wind). Only one track may carry the trigger role. `get_timeline_summary` reads roles back.
- The duck follows where clips sit on the trigger track, not how loud they are, with a fixed ramp of about 0.15 s. Attack and release cannot be set, so say so when a request names them. One unbroken voice clip holds the bed down throughout; a voice cut into many clips lets the bed jump up in every gap, so use a flat bed level there and `automate_gain` for real rises.
- `measure_loudness` reads integrated LUFS, loudness range, true peak and sample peak of the mix, or of one `role`, over the whole timeline or `startSeconds` to `endSeconds`. Where several clips speak it also gives the middle of the voices and each clip that stands off it, with the gain that levels it. Judge those: a radio call or a whisper may be meant to differ. Pass `targetLufs` and `maxTruePeakDbtp` and it names the move. For the speech-to-music difference, measure `role: dialogue` and `role: music` over the same stretch of speech and subtract. The same gain change on every track moves integrated loudness by that many dB and keeps the balance. Compress before raising when the true peak would cross the ceiling.
- Music and effects the project lacks. Check `list_assets` first: an asset already in the bin is free and is placed with `add_clip`. `search_music` takes two or three words of mood or instrument ("calm piano") or an effect's name ("whoosh"). Longer queries are cut short and song titles find nothing. Results carry title, `durationSeconds` and `attributionRequired`, with no tempo, key or vocals flag (`detect_beats` on the placed asset gives its tempo, sections, hits and where it ends). One search, then commit. A named sound has no match only once its own search found nothing usable. `add_music` (`remoteId`, `atSeconds`, `duckUnderTrackId`) lays it on a new track labelled `music`, trimmed to where the picture ends, ducked 12 dB under the track you name, which can be a video track when the sound to clear lives in the picture. An effect lands at `atSeconds` for its own length; relabel its track `sfx` and keep it under the music. Read the duration first: a 40 s track under a 3 min edit stops dead, and any bed that ends with the picture needs a fade-out. Every result is cleared for monetized video. Tell the editor about a required credit; it is saved under Export, Credits.
- Video on an audio track is its sound alone. `add_clip` there lays room tone (a quiet stretch `analyze_silence` finds) under a gap, or the sound of a place under other pictures.
- The Export dialog's Audio section, the editor's step, has a Loudness preset (Social -14, Podcast -16, Broadcast -23 LUFS), noise reduction and a limiter, applied after anything `measure_loudness` reads. Recommend the matching preset.

## Check

- `measure_loudness` on the mix against the destination: integrated within 1 LU, true peak under the ceiling, sample peak not over 0 dBFS. Re-measure after each change and report measured figures, never an estimate.
- Dialogue minus music is at least 10 LU over a stretch where both play.
- `get_clips` on the sound tracks shows no silent gap. `get_clip` shows fades, gain and duck: joins are faded, the bed fades in and out and sits under speech.
- Mutes and roles are deliberate. Alternates are muted, not deleted.
- Nothing here can be heard. Report "applied, not auditioned" and name what to play back: speech over the loudest music passage on a phone speaker at medium volume, each tight join, every sound effect, and the first and last second.
- A duck that sounds obvious wants a lower `reductionDb`. Noise or clipping the controls cannot fix is a limit of the source: keep the least-damaged result and say so.

## Avoid

- Raising everything instead of lowering what competes with the voice.
- A duck that pumps on every breath or short gap.
- Splitting clips to fake a fade or duck, or a one-frame level step.
- A bed at full level over speech, or lyrics under dialogue.
- Music cut mid-phrase or stopped dead.
- A flat `adjust_audio` on a clip that already carries a fade or duck.
- A LUFS figure nothing measured, or "clean audio" nobody heard.
- Promising spectral repair the controls do not have.
