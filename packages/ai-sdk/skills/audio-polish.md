---
name: audio-polish
description: Sound and mix. Make the voice clear, balance or duck music under speech, add fades, EQ and compression, hit a loudness target (LUFS, true peak), add background music or sound effects. Explains adjust_audio, professional_audio, measure_loudness, search_music and add_music.
tools: [get_timeline_summary, get_clips, get_clip, list_assets, adjust_audio, professional_audio, set_track_flags, measure_loudness, analyze_silence, search_music, add_music, add_clip, detect_beats]
---

# Audio polish

The mix. Cutting pauses and filler is `silence-and-filler-cutting`; cutting picture to a track is `beat-synced-editing`.

## Decide

- **Dialogue first.** Match the voice across clips and takes before touching music, because every other level is judged against it.
- **Music under speech is a loudness difference, not a peak reading:** 10 to 14 LU under the voice, ambience about 15 LU under. Start a bed near -18 dB under continuous speech, or duck it 12 to 18 dB where it also plays alone. Then measure.
- **Delivery loudness.** Social and web -14 to -16 LUFS integrated, true peak at or below -1 dBTP; podcast -16 LUFS; EU broadcast -23 LUFS.
- **Every audio join gets a short fade:** 1 to 2 frames on dialogue (longer dulls consonants), 1 to 2 s on music in and out.
- **Keep sound continuous.** A hole between clips reads as a dropout, so carry room tone, ambience or a bed across every join.
- **Music** is instrumental under speech, edited on phrase or bar boundaries with a 1 to 2 s blend, and raised only in gaps of a couple of seconds or more.
- **Sound effects sparingly:** one hit per major reveal, a soft whoosh on a real transition, never over a word.
- **Speech cleanup starts** at a high-pass near 70 to 80 Hz and compression about 3:1 at -18 dB, 20 ms attack, 250 ms release.

## Do

- `adjust_audio` sets a flat `gainDb` and drops any fade, mute, normalize or duck already on the clip. So set flat gains first, then duck and fade, and make later level changes with `professional_audio` `level`, which keeps them.
- One `professional_audio` `level` call fades every dialogue clip in `clipIds`; its `normalize` is a peak, not loudness. Blend two music pieces on separate tracks with `fadeCurve: "equal-power"`. `automate_gain` needs at least two points in rising clip-relative frames and replaces the static gain. In `eq`, pass filters take no `gainDb`.
- `duck_roles` needs roles set with `set_track_flags`; only one track may carry the trigger role. A video track takes a role when its clips carry the sound (camera voice, wind).
- The duck follows where clips sit on the trigger track, not how loud they are, with a fixed ramp of about 0.15 s; say so when a request names attack or release. One unbroken voice clip holds the bed down throughout. A voice cut into many clips lets it jump up in every gap, so use a flat bed there and `automate_gain` for real rises.
- `measure_loudness` names each clip that stands off the other voices and the gain that levels it. Judge those: a radio call or a whisper may be meant to differ. For the speech-to-music difference, measure `role: dialogue` and `role: music` over the same stretch and subtract. The same gain change on every track moves integrated loudness by that many dB and keeps the balance. Compress before raising when the true peak would cross the ceiling.
- **Music and effects the project lacks.** Check `list_assets` first: what is in the bin is free and placed with `add_clip`. Search once with `search_music`, then commit; a named sound has no match only once its own search found nothing. `add_music` trims the track to where the picture ends and ducks it 12 dB under `duckUnderTrackId`. Relabel an effect's track `sfx` and keep it under the music. Read the duration first: a 40 s track under a 3 min edit stops dead, and a bed that ends with the picture needs a fade-out. Tell the editor about a required credit, saved under Export, Credits.
- A video added to an audio track lays only its sound: room tone (a quiet stretch from `analyze_silence`) under a gap, or a place's sound under other pictures.
- Recommend the Export dialog's matching Loudness preset (Social -14, Podcast -16, Broadcast -23 LUFS). It is the editor's step, with noise reduction and a limiter, applied after anything `measure_loudness` reads.

## Check

- `measure_loudness` on the mix after each change: integrated within 1 LU of the destination, true peak under the ceiling, sample peak not over 0 dBFS, dialogue at least 10 LU over music. Report measured figures only.
- `get_clips` on the sound tracks shows no silent gap, and `get_clip` shows the joins and the bed faded.
- Nothing here can be heard. Report "applied, not auditioned" and name what to play back: speech over the loudest music on a phone speaker, each tight join, every sound effect, the first and last second.
- A duck that sounds obvious wants a lower `reductionDb`. Noise or clipping the controls cannot fix is a limit of the source: keep the least-damaged result and say so.

## Avoid

- Raising everything instead of lowering what competes with the voice.
- A duck that pumps on every breath or short gap.
- Splitting clips to fake a fade or duck, or deleting alternates instead of muting them.
- Music cut mid-phrase or stopped dead.
- Promising clean audio nobody heard, or spectral repair the controls do not have.
