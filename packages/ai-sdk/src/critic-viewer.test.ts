/**
 * The checks that judge what a viewer sees and hears: a cut that jumps, a shot that flashes
 * by, a blink of black, music that stops dead.
 *
 * Six recorded runs (2026-12-24) ended "All checks passed" with nothing measuring any of
 * these. Each case here is a small timeline with one such defect, or the nearest thing to it
 * that a viewer would not call a defect.
 */
import { describe, expect, it } from 'vitest';
import { parseProject, type Project } from '@framepilot/timeline-schema';
import { critique, standingFindings, type CheckId, type CriticCheck } from './critic.js';
import { createEditorVoice } from './editor-voice.js';
import { registryVocabulary } from './editor-voice-registry.js';

const FPS = 30;
const at = (frames: number, fps = FPS): number => frames / fps;

type Json = Record<string, unknown>;

const TALK = { id: 'talk', path: 'media/talk.mp4', kind: 'video', durationSeconds: 600 };
const ROOM = { id: 'room', path: 'media/room.mp4', kind: 'video', durationSeconds: 600 };
const LAKE = { id: 'lake', path: 'media/lake.mp4', kind: 'video', durationSeconds: 600 };
const SONG = { id: 'song', path: 'media/song.mp3', kind: 'audio', durationSeconds: 137 };
const HD = { media: { width: 1920, height: 1080 } };

const clip = (id: string, assetId: string, start: number, end: number, over: Json = {}): Json => ({
  id,
  assetId,
  start,
  end,
  sourceStart: 0,
  sourceEnd: end - start,
  effects: [],
  keyframes: [],
  ...over,
});

const lane = (id: string, clips: readonly Json[], over: Json = {}): Json => ({
  id,
  type: 'video',
  ...over,
  clips: clips.map((entry) => ({ ...entry, trackId: id })),
});

const text = (id: string, start: number, end: number): Json =>
  clip(id, '__text__', start, end, {
    effects: [{ id: `${id}_fx`, type: 'text', params: { text: 'THE END' }, keyframes: [] }],
  });

/** Lanes are given front first, as the timeline stores them. */
function project(tracks: readonly Json[], over: Json = {}): Project {
  return parseProject({
    id: 'proj_viewer',
    name: 'Viewer',
    version: 1,
    fps: FPS,
    resolution: { width: 1920, height: 1080 },
    assets: [{ ...TALK, ...HD }, { ...ROOM, ...HD }, { ...LAKE, ...HD }, SONG],
    timeline: { tracks, revision: 1 },
    transcript: [],
    aiMemory: {},
    history: [],
    ...over,
  });
}

const find = (subject: Project, id: CheckId): CriticCheck =>
  critique(subject).checks.find((check) => check.id === id)!;

/** One spoken word every half second of the interview's first five minutes. */
const SPEECH = Array.from({ length: 600 }, (_, i) => ({
  word: `word${String(i)}`,
  start: i * 0.5,
  end: i * 0.5 + 0.4,
  assetId: 'talk',
}));

/** An interview cut at 4 s with ten seconds of the answer taken out. */
const before = clip('before', 'talk', 0, 4, { sourceStart: 20, sourceEnd: 24 });
const after = (over: Json = {}): Json =>
  clip('after', 'talk', 4, 8, { sourceStart: 34, sourceEnd: 38, ...over });

const held = (value: number): Json[] => [
  { id: 'k1', time: 0, property: 'scale', value, easing: 'linear' },
  { id: 'k2', time: 4, property: 'scale', value, easing: 'linear' },
];

describe('jump_cut: does the picture jump on screen?', () => {
  it('warns when ten seconds come out of a talking head and nothing hides the join', () => {
    const found = find(
      project([lane('v1', [before, after()])], { transcript: SPEECH }),
      'jump_cut',
    );
    expect(found.status).toBe('warn');
    expect(found.detail).toContain('4s');
    expect(found.detail).toContain('"after"');
    expect(found.detail).toContain('punch_in');
    expect(found.detail).toContain('cutaway');
  });

  it('passes the same join under a cutaway, which is what the viewer sees instead', () => {
    const cover = clip('cover', 'room', 3, 5);
    const found = find(
      project([lane('broll', [cover]), lane('v1', [before, after()])], { transcript: SPEECH }),
      'jump_cut',
    );
    expect(found.status).toBe('pass');
  });

  it('passes a two-frame removal under a cutaway too', () => {
    const near = after({ sourceStart: 24 + at(2), sourceEnd: 28 + at(2) });
    const cover = clip('cover', 'room', 3, 5);
    expect(
      find(project([lane('broll', [cover]), lane('v1', [before, near])]), 'jump_cut').status,
    ).toBe('pass');
  });

  it('still warns when the layer in front is hidden, or only a window in the corner', () => {
    const cover = clip('cover', 'room', 3, 5);
    const hidden = project(
      [lane('broll', [cover], { hidden: true }), lane('v1', [before, after()])],
      { transcript: SPEECH },
    );
    expect(find(hidden, 'jump_cut').status).toBe('warn');
    const window = project(
      [lane('broll', [{ ...cover, keyframes: held(0.3) }]), lane('v1', [before, after()])],
      { transcript: SPEECH },
    );
    expect(find(window, 'jump_cut').status).toBe('warn');
  });

  it('passes a cutaway that is itself zoomed, because it still fills the frame', () => {
    const cover = clip('cover', 'room', 3, 5, { keyframes: held(1.2) });
    const found = find(
      project([lane('broll', [cover]), lane('v1', [before, after()])], { transcript: SPEECH }),
      'jump_cut',
    );
    expect(found.status).toBe('pass');
  });

  it('passes a held punch-in and warns on a zoom that has not started at the cut', () => {
    const punched = project([lane('v1', [before, after({ keyframes: held(1.2) })])], {
      transcript: SPEECH,
    });
    expect(find(punched, 'jump_cut').status).toBe('pass');
    const [start, end] = held(1.2);
    const creeping = project(
      [lane('v1', [before, after({ keyframes: [{ ...start, value: 1 }, end] })])],
      { transcript: SPEECH },
    );
    expect(find(creeping, 'jump_cut').status).toBe('warn');
  });

  it('reads a crop as framing: a tighter crop passes, the same crop on both sides warns', () => {
    const tight = { x: 0.1, y: 0.1, width: 0.8, height: 0.8 };
    const reframed = project([lane('v1', [before, after({ crop: tight })])], {
      transcript: SPEECH,
    });
    expect(find(reframed, 'jump_cut').status).toBe('pass');
    const same = project([lane('v1', [{ ...before, crop: tight }, after({ crop: tight })])], {
      transcript: SPEECH,
    });
    expect(find(same, 'jump_cut').status).toBe('warn');
  });

  it('sees a jump between two lanes, where one speaker clip hands over to the next', () => {
    const found = find(
      project([lane('v2', [after()]), lane('v1', [before])], { transcript: SPEECH }),
      'jump_cut',
    );
    expect(found.status).toBe('warn');
  });

  it('passes a dissolve over the join', () => {
    const dissolve = {
      id: 'after__transition',
      type: 'transition',
      params: { kind: 'cross-dissolve', durationSeconds: 0.3, fromClipId: 'before' },
      keyframes: [],
    };
    const found = find(
      project([lane('v1', [before, after({ effects: [dissolve] })])], { transcript: SPEECH }),
      'jump_cut',
    );
    expect(found.status).toBe('pass');
  });

  it('leaves two far-apart moments of one silent reel alone: they are different shots', () => {
    // A montage cut from one long file is the ordinary single-camera travel or ride edit.
    expect(find(project([lane('v1', [before, after()])]), 'jump_cut').status).toBe('pass');
  });

  it('does not read two holds of the same still as a jump', () => {
    const still = { id: 'still', path: 'media/s.jpg', kind: 'image', ...HD };
    const found = find(
      project(
        [
          lane('v1', [
            clip('a', 'still', 0, 4),
            clip('b', 'still', 4, 8, { sourceStart: 1, sourceEnd: 5 }),
          ]),
        ],
        {
          assets: [still],
        },
      ),
      'jump_cut',
    );
    expect(found.status).toBe('pass');
  });
});

describe('flash_frame: does a shot flash by too short to see?', () => {
  it('warns on one frame of another shot', () => {
    const found = find(
      project([
        lane('v1', [
          clip('a', 'room', 0, 4),
          clip('sliver', 'lake', 4, at(121)),
          clip('b', 'talk', at(121), 8),
        ]),
      ]),
      'flash_frame',
    );
    expect(found.status).toBe('warn');
    expect(found.detail).toContain('"sliver"');
    expect(found.detail).toContain('1 frame');
    expect(found.detail).toContain('delete_clip');
  });

  it('leaves a deliberate two-frame flash of another shot alone', () => {
    const found = find(
      project([
        lane('v1', [
          clip('a', 'room', 0, 4),
          clip('flash', 'lake', 4, at(122)),
          clip('b', 'talk', at(122), 8),
        ]),
      ]),
      'flash_frame',
    );
    expect(found.status).toBe('pass');
  });

  it('warns on a four-frame leftover of the shot beside it', () => {
    const found = find(
      project([
        lane('v1', [
          clip('a', 'room', 0, 4),
          clip('leftover', 'room', 4, at(124), { sourceStart: 90, sourceEnd: 90 + at(4) }),
          clip('b', 'talk', at(124), 8),
        ]),
      ]),
      'flash_frame',
    );
    expect(found.status).toBe('warn');
    expect(found.detail).toContain('4 frames');
  });

  it('warns when the talking head peeks out for three frames between two cutaways', () => {
    const found = find(
      project([
        lane('broll', [clip('one', 'room', 2, 4), clip('two', 'lake', at(123), 6)]),
        lane('v1', [clip('host', 'talk', 0, 10)]),
      ]),
      'flash_frame',
    );
    expect(found.status).toBe('warn');
    expect(found.detail).toContain('"host"');
    expect(found.detail).toContain('3 frames');
  });

  it('passes a short piece that runs on from its neighbours, and one nobody sees', () => {
    const seam = find(
      project([
        lane('v1', [
          clip('a', 'talk', 0, 4),
          clip('mid', 'talk', 4, at(122), { sourceStart: 4, sourceEnd: at(122) }),
          clip('b', 'talk', at(122), 8, { sourceStart: at(122), sourceEnd: 8 }),
        ]),
      ]),
      'flash_frame',
    );
    expect(seam.status).toBe('pass');
    const covered = find(
      project([
        lane('broll', [clip('cover', 'room', 3, 5)]),
        lane('v1', [
          clip('a', 'talk', 0, 4),
          clip('sliver', 'lake', 4, at(121)),
          clip('b', 'talk', at(121), 8),
        ]),
      ]),
      'flash_frame',
    );
    expect(covered.status).toBe('pass');
  });

  it('measures time, not a frame count: three frames at 60 fps are a flash too', () => {
    const found = find(
      project(
        [
          lane('v1', [
            clip('a', 'room', 0, 4),
            clip('sliver', 'lake', 4, at(243, 60)),
            clip('b', 'talk', at(243, 60), 8),
          ]),
        ],
        { fps: 60 },
      ),
      'flash_frame',
    );
    expect(found.status).toBe('warn');
    expect(found.detail).toContain('3 frames');
  });
});

describe('short_black: does the picture blink to black?', () => {
  const gap = (frames: number): Json[] => [
    clip('a', 'room', 0, 4),
    clip('b', 'lake', at(120 + frames), 9),
  ];

  it('warns on a five-frame hole between two shots', () => {
    const found = find(project([lane('v1', gap(5))]), 'short_black');
    expect(found.status).toBe('warn');
    expect(found.detail).toContain('5 frames');
    expect(found.detail).toContain('4s');
    expect(found.detail).toContain('ripple_delete');
  });

  it('leaves a hole of a second to picture_coverage, so nothing is said twice', () => {
    const subject = project([lane('v1', gap(30))]);
    expect(find(subject, 'short_black').status).toBe('pass');
    expect(find(subject, 'picture_coverage').status).toBe('warn');
  });

  it('passes a hole that a lower layer fills, and warns when that layer is hidden', () => {
    const under = clip('under', 'talk', 0, 9);
    expect(find(project([lane('v1', gap(5)), lane('v0', [under])]), 'short_black').status).toBe(
      'pass',
    );
    expect(
      find(project([lane('v1', gap(5)), lane('v0', [under], { hidden: true })]), 'short_black')
        .status,
    ).toBe('warn');
  });

  it('passes a card on black, and a shot that fades out to black', () => {
    const card = lane('titles', [text('card', 3.9, 4.8)], { type: 'overlay' });
    expect(find(project([card, lane('v1', gap(20))]), 'short_black').status).toBe('pass');
    const [first, second] = gap(20);
    const fading = {
      ...first,
      keyframes: [
        { id: 'o1', time: 3, property: 'opacity', value: 1, easing: 'linear' },
        { id: 'o2', time: 4, property: 'opacity', value: 0, easing: 'linear' },
      ],
    };
    expect(find(project([lane('v1', [fading, second!])]), 'short_black').status).toBe('pass');
  });

  it('warns when the programme opens on a few black frames', () => {
    const found = find(project([lane('v1', [clip('a', 'room', at(3), 4)])]), 'short_black');
    expect(found.status).toBe('warn');
    expect(found.detail).toContain('3 frames');
  });
});

describe('sound_end: does the music stop dead at the end?', () => {
  const picture = lane('v1', [clip('shot', 'room', 0, 30)], { muted: true });
  const gain = (params: Json, keyframes: Json[] = []): Json => ({
    effects: [{ id: 'gain', type: 'audio_gain', params: { gainDb: 0, ...params }, keyframes }],
  });
  const music = (over: Json = {}, track: Json = {}): Json =>
    lane('music', [clip('bed', 'song', 0, 30, over)], { type: 'audio', ...track });
  const status = (tracks: readonly Json[], over: Json = {}): string =>
    find(project(tracks, over), 'sound_end').status;

  it('warns when a song is chopped at the end with minutes of it left', () => {
    const found = find(project([music(), picture]), 'sound_end');
    expect(found.status).toBe('warn');
    expect(found.detail).toContain('30s');
    expect(found.detail).toContain('"bed"');
    expect(found.detail).toContain('fadeOutSeconds');
  });

  it('passes a fade-out, whether set on the clip or drawn as volume points', () => {
    expect(status([music(gain({ fadeOutSeconds: 1.5 })), picture])).toBe('pass');
    const drawn = gain({}, [
      { id: 'g1', time: 28, property: 'gainDb', value: 0, easing: 'linear' },
      { id: 'g2', time: 30, property: 'gainDb', value: -60, easing: 'linear' },
    ]);
    expect(status([music(drawn), picture])).toBe('pass');
  });

  it('warns on a two-frame fade: that stops the click, not the chop', () => {
    expect(status([music(gain({ fadeOutSeconds: at(2) })), picture])).toBe('warn');
  });

  it('passes a song that ends because the recording does', () => {
    expect(status([music({ sourceStart: 107, sourceEnd: 137 }), picture])).toBe('pass');
  });

  it('passes a song already quiet where it is cut, read off its waveform', () => {
    const peaks = (tail: number): Json => ({
      ...SONG,
      media: {
        peaks: Array.from({ length: 1370 }, (_, i) => (i >= 280 && i < 310 ? tail : 0.8)),
        peaksPerSecond: 10,
      },
    });
    const room = { ...ROOM, ...HD };
    expect(status([music(), picture], { assets: [room, peaks(0.001)] })).toBe('pass');
    expect(status([music(), picture], { assets: [room, peaks(0.8)] })).toBe('warn');
  });

  it('has nothing to say about speech, a muted track or a bed that ended earlier', () => {
    expect(status([music({}, { role: 'dialogue' }), picture])).toBe('skipped');
    const narrated = SPEECH.map((word) => ({ ...word, assetId: 'song' }));
    expect(status([music(), picture], { transcript: narrated })).toBe('skipped');
    expect(status([music({}, { muted: true }), picture])).toBe('skipped');
    expect(status([lane('music', [clip('bed', 'song', 0, 20)], { type: 'audio' }), picture])).toBe(
      'skipped',
    );
  });

  it('judges a picture track only when it is labelled music or effects', () => {
    const concert = [clip('concert', 'room', 0, 30)];
    expect(status([lane('v1', concert)])).toBe('skipped');
    expect(status([lane('v1', concert, { role: 'music' })])).toBe('warn');
  });
});

describe('how the findings are said', () => {
  /** One timeline with all four defects, under ids of the length real runs mint. */
  const broken = project(
    [
      lane('video_cutaway_1', [
        clip('clip__video_cutaway_1_asset_broll_mer_room_12000', 'lake', 12, at(361)),
      ]),
      lane('v1', [
        clip('clip__v1_asset_interview_jeb_0', 'talk', 0, 4, { sourceStart: 20, sourceEnd: 24 }),
        clip('clip__v1_asset_interview_jeb_4000', 'talk', 4, 8, { sourceStart: 34, sourceEnd: 38 }),
        clip('clip__v1_asset_interview_jeb_8200', 'talk', 8.2, 30, {
          sourceStart: 60,
          sourceEnd: 81.8,
        }),
      ]),
      lane('music', [clip('clip__music_asset_music_perspective_0', 'song', 0, 30)], {
        type: 'audio',
      }),
    ],
    { transcript: SPEECH },
  );
  const IDS: readonly CheckId[] = ['jump_cut', 'flash_frame', 'short_black', 'sound_end'];

  it('fits the finding, the place and the remedy in the line the model reads each turn', () => {
    const lines = standingFindings(broken);
    const remedies: Record<string, string> = {
      jump_cut: 'punch_in',
      flash_frame: 'delete_clip',
      short_black: 'ripple_delete',
      sound_end: 'fadeOutSeconds',
    };
    for (const id of IDS) {
      const { label } = critique(broken).checks.find((check) => check.id === id)!;
      const line = lines.find((candidate) => candidate.includes(label));
      expect(line, id).toContain(remedies[id]);
    }
  });

  it('reaches the editor with no id and no tool name', () => {
    const voice = createEditorVoice({ ...registryVocabulary(), project: broken });
    for (const id of IDS) {
      const { detail, status } = critique(broken).checks.find((check) => check.id === id)!;
      expect(status, id).toBe('warn');
      expect(voice.notice(detail), id).not.toMatch(/[a-z]_[a-z]|[a-z][A-Z]/);
    }
  });
});
