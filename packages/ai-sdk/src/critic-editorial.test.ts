/**
 * The editorial checks (context-management Phase 4).
 *
 * Read the Critic's original fourteen as an editor: every one answers "is the deliverable
 * well-formed?" — the right length, the right aspect, no missing media, no clipping,
 * nothing black. Not one answers "is this a good cut?". These six do, and this suite holds
 * them to the rules the phase set: every threshold stated in frames with a rationale,
 * every check computable from state the run already holds, and every check either naming
 * the tool that fixes it or saying plainly that it is diagnostic.
 */
import { describe, expect, it } from 'vitest';
import { parseProject, type Clip, type Project } from '@framepilot/timeline-schema';
import { critique, standingFindings, type CheckId, type CriticCheck } from './critic.js';

const FPS = 30;
const frame = (n: number): number => n / FPS;

const clip = (
  id: string,
  start: number,
  end: number,
  over: Partial<Clip> = {},
): Record<string, unknown> => ({
  id,
  trackId: 'video_1',
  assetId: 'asset_1',
  start,
  end,
  sourceStart: start,
  sourceEnd: end,
  effects: [],
  keyframes: [],
  ...over,
});

function project(
  clips: readonly Record<string, unknown>[],
  over: Record<string, unknown> = {},
): Project {
  return parseProject({
    id: 'proj_e',
    name: 'Editorial',
    version: 1,
    fps: FPS,
    resolution: { width: 1920, height: 1080 },
    assets: [
      { id: 'asset_1', path: 'media/a.mp4', kind: 'video', durationSeconds: 600 },
      { id: 'asset_2', path: 'media/b.mp4', kind: 'video', durationSeconds: 600 },
      { id: 'asset_music', path: 'media/m.mp3', kind: 'audio', durationSeconds: 600 },
    ],
    timeline: { tracks: [{ id: 'video_1', type: 'video', clips }], revision: 1 },
    transcript: [],
    aiMemory: {},
    history: [],
    ...over,
  });
}

const checkOf = (report: { checks: readonly CriticCheck[] }, id: CheckId): CriticCheck =>
  report.checks.find((c) => c.id === id)!;

describe('jump_cut — is that the same shot cut to itself?', () => {
  it('fires when a small removal leaves the framing unchanged across the cut', () => {
    // A silence removal of 20 frames: the speaker has not visibly moved, so the splice
    // reads as the picture stuttering.
    const found = checkOf(
      critique(
        project([
          clip('a', 0, 4),
          clip('b', 4, 8, { sourceStart: 4 + frame(20), sourceEnd: 8 + frame(20) }),
        ]),
      ),
      'jump_cut',
    );
    expect(found.status).toBe('warn');
    expect(found.detail).toContain('two moments of one recording');
    // A check the agent cannot act on trains it to ignore the critic — so it names tools.
    expect(found.detail).toContain('add_stock');
    expect(found.detail).toContain('punch_in');
  });

  it('names both clips and where each reads the source, and the fix for a skip nobody meant', () => {
    // Run 88c8b27d: a speed ramp fitted to its slot stopped reading the shot at 2.287 s and
    // the next clip resumed at 2.5 s. The fix is a continuous source, not a bigger jump.
    const found = checkOf(
      critique(
        project([
          clip('ramp', 0, 4, { sourceStart: 0, sourceEnd: 2.287 }),
          clip('rest', 4, 8, { sourceStart: 2.5, sourceEnd: 6.5 }),
        ]),
      ),
      'jump_cut',
    );
    expect(found.status).toBe('warn');
    expect(found.detail).toContain('"ramp" stops at source 2.287s, "rest" resumes at 2.5s');
    expect(found.detail).toContain('make the source continuous');
    expect(found.detail).toContain('replace_clip it with its own asset and that sourceStart');
    // The old remedy pointed the other way.
    expect(found.detail).not.toContain('past the match');
  });

  it('does NOT fire on a plain split, where the footage runs on across the seam', () => {
    // Contiguous source is an invisible seam. Firing here would flag every split_clip.
    const found = checkOf(critique(project([clip('a', 0, 4), clip('b', 4, 8)])), 'jump_cut');
    expect(found.status).toBe('pass');
  });

  it('does NOT fire when the cut is between two different assets', () => {
    const found = checkOf(
      critique(
        project([
          clip('a', 0, 4),
          clip('b', 4, 8, { assetId: 'asset_2', sourceStart: 0, sourceEnd: 4 }),
        ]),
      ),
      'jump_cut',
    );
    expect(found.status).toBe('pass');
  });

  it('does NOT fire when enough source was removed for the shot to have changed', () => {
    const found = checkOf(
      critique(project([clip('a', 0, 4), clip('b', 4, 8, { sourceStart: 60, sourceEnd: 64 })])),
      'jump_cut',
    );
    expect(found.status).toBe('pass');
  });

  it('is honestly skipped when there are no cuts at all', () => {
    expect(checkOf(critique(project([clip('a', 0, 8)])), 'jump_cut').status).toBe('skipped');
  });
});

describe('word_severed — did I cut through a word?', () => {
  const words = [
    { word: 'the', start: 0, end: 0.5 },
    { word: 'hand', start: 0.6, end: 1.4 },
    { word: 'lands', start: 1.5, end: 2.2 },
  ];

  it('fails a cut that lands strictly inside a word', () => {
    // 1.0s is frame 30, in the middle of "hand" (frames 18–42).
    const found = checkOf(
      checkProject([clip('a', 0, 1), clip('b', 1, 3, { sourceStart: 5, sourceEnd: 7 })], words),
      'word_severed',
    );
    expect(found.status).toBe('fail');
    expect(found.detail).toContain('"hand"');
    expect(found.detail).toContain('get_mapped_transcript');
  });

  /**
   * Run `session6` lost three turns to this message and one of them cost $3.19.
   *
   * `podcast-highlight-60s` r3 read "Starting" at `startFrame: 808` from
   * `get_mapped_transcript` — 26.9333s, safely before the word — and then passed
   * `end: 26.82` in SECONDS. Quantisation rounded that to frame 805, carrying the source
   * out to 26.9667s, eight tenths of a frame inside the word. The run had the right frame
   * and the wrong unit, and the message told it to "trim_clip … to that frame" using a
   * tool whose arguments are seconds. Naming the second, and the division that produces
   * it, is the difference between a report and an instruction that can be followed.
   */
  it('names the SECOND to cut at, because the tools it names take seconds', () => {
    const found = checkOf(
      checkProject([clip('a', 0, 1), clip('b', 1, 3, { sourceStart: 5, sourceEnd: 7 })], words),
      'word_severed',
    );
    expect(found.status).toBe('fail');
    // Frame 30 at 30fps is exactly 1s — the boundary the run actually has to move.
    expect(found.detail).toContain('frame 30 = 1s');
    expect(found.detail).toContain('take SECONDS');
    expect(found.detail).toContain('DIVIDED BY the project frame rate (30)');
  });

  it('does not call a split inside a word a cut: the sound runs straight across it', () => {
    // A split made for a punch-in: both halves play on, and the viewer hears "hand" whole.
    const found = checkOf(checkProject([clip('a', 0, 1), clip('b', 1, 3)], words), 'word_severed');
    expect(found.status).toBe('pass');
  });

  it('passes a cut on a word boundary — before the word is not through it', () => {
    // 1.5s is frame 45, exactly where "lands" begins.
    const found = checkOf(
      checkProject(
        [clip('a', 0, 1.5), clip('b', 1.5, 3, { sourceStart: 1.5, sourceEnd: 3 })],
        words,
      ),
      'word_severed',
    );
    expect(found.status).toBe('pass');
  });

  it('finds a severed word near the END of the transcript, not only the middle', () => {
    // The bound the binary search has to get right: every word starts before this cut, so
    // the lower bound is past the end of the list and the walk has to start behind it.
    const many = Array.from({ length: 200 }, (_, i) => ({
      word: `w${i}`,
      start: i * 0.5,
      end: i * 0.5 + 0.4,
    }));
    const cut = 99.2; // inside w198 (99.0–99.4)
    const found = checkOf(
      checkProject(
        [clip('a', 0, cut), clip('b', cut, 120, { sourceStart: 200, sourceEnd: 220.8 })],
        many,
      ),
      'word_severed',
    );
    expect(found.status).toBe('fail');
    expect(found.detail).toContain('"w198"');
  });

  it('finds a long word a short one sits inside', () => {
    // Overlapping words are rare but not impossible (a re-transcribed span, two speakers).
    // Stopping the walk at the first word that does not cover the cut would miss the long
    // one, so the walk is bounded by the longest word instead.
    const overlapping = [
      { word: 'looooong', start: 0, end: 4 },
      { word: 'short', start: 0.2, end: 0.5 },
    ];
    const found = checkOf(
      checkProject(
        [clip('a', 0, 2), clip('b', 2, 6, { sourceStart: 10, sourceEnd: 14 })],
        overlapping,
      ),
      'word_severed',
    );
    expect(found.status).toBe('fail');
    expect(found.detail).toContain('"looooong"');
  });

  it('is honestly skipped with no transcript rather than passing', () => {
    const found = checkOf(critique(project([clip('a', 0, 1), clip('b', 1, 3)])), 'word_severed');
    expect(found.status).toBe('skipped');
    expect(found.detail).toContain('no transcript');
  });

  /**
   * Desktop run `001be135`: the footage sat on a MUTED track under a separate voiceover, and
   * the transcript belonged to the footage's own (silent) soundtrack. Every picture cut was
   * judged against words nobody hears, the run was re-opened five times over it, and it
   * failed with 162 changes applied. A cut severs a word only where the word is heard.
   */
  it('does not judge a cut on a muted track — no word is heard there to sever', () => {
    const muted = project([clip('a', 0, 1), clip('b', 1, 3, { sourceStart: 1, sourceEnd: 3 })], {
      transcript: words,
    });
    const silent: Project = {
      ...muted,
      timeline: {
        ...muted.timeline,
        tracks: muted.timeline.tracks.map((track) => ({ ...track, muted: true })),
      },
    };
    expect(checkOf(critique(silent), 'word_severed').status).toBe('pass');
  });

  it('does not judge a cut on a clip whose own audio is muted', () => {
    const gainMuted = {
      id: 'g',
      type: 'audio_gain',
      params: { gainDb: 0, muted: true },
      keyframes: [],
    };
    const found = checkOf(
      checkProject(
        [
          clip('a', 0, 1, { effects: [gainMuted] as Clip['effects'] }),
          clip('b', 1, 3, {
            sourceStart: 1,
            sourceEnd: 3,
            effects: [gainMuted] as Clip['effects'],
          }),
        ],
        words,
      ),
      'word_severed',
    );
    expect(found.status).toBe('pass');
  });

  function checkProject(
    clips: readonly Record<string, unknown>[],
    transcript: readonly { word: string; start: number; end: number }[],
  ): { checks: readonly CriticCheck[] } {
    return critique(project(clips, { transcript }));
  }
});

/**
 * Headless run 2026-12-24 (claude-opus-5-5): five clips of an interview, 49 s, with gaps between
 * some of them. The last one ran one word into the next sentence and the self-check passed.
 */
describe('speech edges — does each clip of a talking head start and stop cleanly?', () => {
  const TAKE =
    'We trained for months. And when the crew first flipped the switch it worked. ' +
    'The MER as a whole got us there and it was our Super Bowl yesterday. And then we went home.';
  // Word i runs 0.4i → 0.4i + 0.3 s of source.
  const transcript = TAKE.split(' ').map((word, i) => ({
    word,
    start: Math.round(i * 40) / 100,
    end: Math.round(i * 40 + 30) / 100,
    assetId: 'asset_1',
  }));
  const speech = (id: string, start: number, sourceStart: number, sourceEnd: number) =>
    clip(id, start, Math.round((start + sourceEnd - sourceStart) * 1000) / 1000, {
      sourceStart,
      sourceEnd,
    });
  const review = (clips: readonly Record<string, unknown>[], over: Record<string, unknown> = {}) =>
    critique(project(clips, { transcript, ...over }));

  it('finds the word of the next sentence the programme ends on', () => {
    // Opens mid-sentence on "when", then a gap, then closes on "yesterday. And".
    const report = review([speech('open', 0, 2, 5.6), speech('close', 5, 5.6, 12)]);
    const stray = checkOf(report, 'stray_words');
    expect(stray.status).toBe('warn');
    expect(stray.detail).toBe(
      'The speech ending at 11.4s runs 1 word into the next sentence: stopping at 10.9s ends it ' +
        'on "yesterday."',
    );
    // The cold open mid-sentence is a choice, and no word is cut anywhere.
    expect(checkOf(report, 'word_severed').status).toBe('pass');
    expect(report.ok).toBe(true);
  });

  it('finds the tail of the previous sentence a clip opens on', () => {
    const report = review([speech('c', 3, 4.8, 11.5)]);
    expect(checkOf(report, 'stray_words')).toMatchObject({
      status: 'warn',
      detail:
        'The speech starting at 3s opens on the last 2 words of the sentence before: starting ' +
        'at 3.8s opens it on "The".',
    });
  });

  it('finds a word cut at the programme head, at a gap and at the programme tail', () => {
    // 2.1s is inside "when" (2.0–2.3); 5.4s inside "worked." (5.2–5.5); 11.4s inside "yesterday.".
    const report = review([speech('a', 0, 2.1, 5.4), speech('b', 6, 5.6, 11.4)]);
    expect(checkOf(report, 'word_severed')).toMatchObject({
      status: 'warn',
      detail:
        'The speech starting at 0s opens inside "when": starting 0.1s earlier keeps the word, ' +
        '0.2s later leaves it out. The speech ending at 3.3s stops inside "worked.": ending ' +
        '0.1s later keeps the word, 0.2s earlier leaves it out. The speech ending at 11.8s ' +
        'stops inside "yesterday.": ending 0.1s later keeps the word, 0.2s earlier leaves it out.',
    });
    expect(report.ok).toBe(true);
  });

  it('judges speech on a sound track, where the picture above it is silent', () => {
    const voice = { ...speech('v', 0, 5.6, 12), trackId: 'audio_1' };
    const report = review([], {
      timeline: { tracks: [{ id: 'audio_1', type: 'audio', clips: [voice] }], revision: 1 },
    });
    expect(checkOf(report, 'stray_words').status).toBe('warn');
  });

  it('says one thing about an edge: the stray word, not also that it is cut', () => {
    const report = review([speech('close', 0, 5.6, 11.8)]); // inside "And", most of it heard
    expect(checkOf(report, 'stray_words').status).toBe('warn');
    expect(checkOf(report, 'word_severed').status).toBe('pass');
  });

  it('names no clip, asset or tool: the editor reads the same line', () => {
    const report = review([speech('clip_9f2', 0, 2.1, 5.4), speech('clip_7ab', 5, 5.6, 12)]);
    for (const id of ['stray_words', 'word_severed'] as const) {
      expect(checkOf(report, id).status).toBe('warn');
      expect(checkOf(report, id).detail).not.toMatch(/[a-z]+_[a-z0-9]+/);
    }
  });

  it('counts past the third edge instead of listing every one', () => {
    const clips = Array.from({ length: 5 }, (_, i) => speech(`c${String(i)}`, i * 10, 5.6, 12));
    const { detail } = checkOf(review(clips), 'stray_words');
    expect(detail.match(/The speech/g)).toHaveLength(3);
    expect(detail).toContain('2 more edges do the same');
  });

  it('finds nothing in a montage: b-roll and a sung bed cut anywhere', () => {
    const lyrics = transcript.map((word) => ({ ...word, assetId: 'asset_music' }));
    const shots = Array.from({ length: 6 }, (_, i) =>
      clip(`shot${String(i)}`, i * 2, i * 2 + 2, {
        assetId: 'asset_2',
        sourceStart: i * 7.13,
        sourceEnd: i * 7.13 + 2,
      }),
    );
    const bed = { ...speech('bed', 0, 0.1, 11.7), assetId: 'asset_music', trackId: 'audio_1' };
    const report = review([], {
      transcript: lyrics,
      timeline: {
        tracks: [
          { id: 'video_1', type: 'video', clips: shots },
          { id: 'audio_1', type: 'audio', role: 'music', clips: [bed] },
        ],
        revision: 1,
      },
    });
    expect(['pass', 'skipped']).toContain(checkOf(report, 'word_severed').status);
    expect(checkOf(report, 'stray_words').status).toBe('skipped');
  });

  it('tells the model while it works, not only at the end', () => {
    const before = project([], { transcript });
    const after = project([speech('close', 0, 5.6, 12)], { transcript });
    expect(standingFindings(after, {}, before)).toContain(
      '[note] No stray words where speech starts or stops: The speech ending at 6.4s runs 1 word ' +
        'into the next sentence: stopping at 5.9s ends it on "yesterday."',
    );
  });
});

describe('dead_air — is there nothing at the head or the tail?', () => {
  const words = [{ word: 'hello', start: 4, end: 4.5 }];

  it('warns about a long silent head, in frames, and names the tool', () => {
    const found = checkOf(critique(project([clip('a', 0, 6)], { transcript: words })), 'dead_air');
    expect(found.status).toBe('warn');
    expect(found.detail).toContain('120 frames');
    expect(found.detail).toContain('ripple_delete');
  });

  it('passes when speech starts and ends close to the sequence', () => {
    const found = checkOf(
      critique(project([clip('a', 0, 1)], { transcript: [{ word: 'hi', start: 0.1, end: 0.9 }] })),
      'dead_air',
    );
    expect(found.status).toBe('pass');
  });

  it('cites the evidence handle when the run measured silence itself (P4.3)', () => {
    const found = checkOf(
      critique(project([clip('a', 0, 6)], { transcript: words }), {
        silences: { ranges: [{ start: 0, end: 4 }], handle: 'ev_7' },
      }),
      'dead_air',
    );
    // A finding that cites ev_7 is one the editor can go and read; a bare number is one
    // they have to take on trust.
    expect(found.detail).toContain('ev_7');
  });

  it('is skipped, not passed, when there is no dialogue to measure against', () => {
    expect(checkOf(critique(project([clip('a', 0, 6)])), 'dead_air').status).toBe('skipped');
  });

  it('without waveform peaks, says the dialogue alone decided', () => {
    const found = checkOf(critique(project([clip('a', 0, 6)], { transcript: words })), 'dead_air');
    expect(found.detail).toContain('measured against the dialogue alone');
  });
});

describe('dead_air — a stretch with no words is dead air only if nothing is heard there', () => {
  // Waveform peaks as the engine stores them: max |sample| per bucket, 10 buckets a second.
  const PEAKS_PER_SECOND = 10;
  const ROOM_TONE = 0.01; // -40 dBFS: speech-9min's pauses peak at -30 to -38.
  const LOUD = 0.3; // -10 dBFS: a music bed, a crowd.
  const peaks = (seconds: number, level: (second: number) => number): number[] =>
    Array.from({ length: seconds * PEAKS_PER_SECOND }, (_, bucket) =>
      level(bucket / PEAKS_PER_SECOND),
    );
  const assetsWith = (footage: number[], music: number[] = peaks(600, () => LOUD)) => [
    {
      id: 'asset_1',
      path: 'media/a.mp4',
      kind: 'video',
      durationSeconds: 600,
      media: { peaks: footage, peaksPerSecond: PEAKS_PER_SECOND },
    },
    {
      id: 'asset_music',
      path: 'media/m.mp3',
      kind: 'audio',
      durationSeconds: 600,
      media: { peaks: music, peaksPerSecond: PEAKS_PER_SECOND },
    },
  ];
  const spoken = [{ word: 'hello', start: 0.1, end: 2 }];
  const music = (start: number, end: number, over: Record<string, unknown> = {}) => ({
    id: 'music_1',
    type: 'audio',
    clips: [
      {
        ...clip('bed', start, end, {
          assetId: 'asset_music',
          sourceStart: 0,
          sourceEnd: end - start,
        }),
        trackId: 'music_1',
      },
    ],
    ...over,
  });
  const withTracks = (
    footage: number[],
    extra: readonly Record<string, unknown>[],
    musicPeaks?: number[],
  ): Project =>
    project([clip('a', 0, 6)], {
      assets: assetsWith(footage, musicPeaks),
      transcript: spoken,
      timeline: {
        tracks: [{ id: 'video_1', type: 'video', clips: [clip('a', 0, 6)] }, ...extra],
        revision: 1,
      },
    });

  it('a quiet room-tone tail after the last word is still dead air (talking head)', () => {
    const found = checkOf(
      critique(
        withTracks(
          peaks(600, () => ROOM_TONE),
          [],
        ),
      ),
      'dead_air',
    );
    expect(found.status).toBe('warn');
    expect(found.detail).toContain('120 frames (2–6s) after the last word');
    expect(found.detail).toContain('no sound above -30 dBFS');
    expect(found.detail).not.toContain('dialogue alone');
  });

  it('a music tail is not dead air (run x59-1: the bed and the crowd after the last call)', () => {
    const found = checkOf(
      critique(
        withTracks(
          peaks(600, () => ROOM_TONE),
          [music(2, 6)],
        ),
      ),
      'dead_air',
    );
    expect(found.status).toBe('pass');
    expect(found.detail).toContain('sound above -30 dBFS plays there');
  });

  it('a head with a loud natural-sound opening is not dead air', () => {
    const opening = peaks(600, (second) => (second < 4 ? LOUD : ROOM_TONE));
    const found = checkOf(
      critique(
        project([clip('a', 0, 4.5)], {
          assets: assetsWith(opening),
          transcript: [{ word: 'hello', start: 4, end: 4.4 }],
        }),
      ),
      'dead_air',
    );
    expect(found.status).toBe('pass');
  });

  it('reports only the part of a tail where nothing plays', () => {
    const found = checkOf(
      critique(
        withTracks(
          peaks(600, () => ROOM_TONE),
          [music(2, 3)],
        ),
      ),
      'dead_air',
    );
    expect(found.status).toBe('warn');
    expect(found.detail).toContain('90 frames (3–6s) after the last word');
  });

  it('follows the mix: a muted bed, or one gained into the floor, is not heard', () => {
    const roomTone = peaks(600, () => ROOM_TONE);
    const muted = checkOf(
      critique(withTracks(roomTone, [music(2, 6, { muted: true })])),
      'dead_air',
    );
    expect(muted.status).toBe('warn');
    const quietBed = music(2, 6);
    const [bed] = quietBed.clips;
    const gained = {
      ...quietBed,
      clips: [
        {
          ...bed!,
          effects: [{ id: 'g', type: 'audio_gain', params: { gainDb: -40 }, keyframes: [] }],
        },
      ],
    };
    expect(checkOf(critique(withTracks(roomTone, [gained])), 'dead_air').status).toBe('warn');
  });

  it('honours a fade: the tail is silent from where the faded bed drops under the floor', () => {
    // A -24.4 dBFS bed fading out linearly over the 4 s tail falls under -30 dBFS once its
    // gain is below 0.527, 1.89 s in (3.89 s). Without the fade the whole tail is heard.
    const QUIET_BED = 0.06;
    const fading = music(2, 6);
    const [bed] = fading.clips;
    const faded = {
      ...fading,
      clips: [
        {
          ...bed!,
          effects: [{ id: 'g', type: 'audio_gain', params: { fadeOutSeconds: 4 }, keyframes: [] }],
        },
      ],
    };
    const roomTone = peaks(600, () => ROOM_TONE);
    const bedPeaks = peaks(600, () => QUIET_BED);
    const found = checkOf(critique(withTracks(roomTone, [faded], bedPeaks)), 'dead_air');
    expect(found.status).toBe('warn');
    expect(found.detail).toContain('63 frames (3.9–6s) after the last word');
    expect(checkOf(critique(withTracks(roomTone, [fading], bedPeaks)), 'dead_air').status).toBe(
      'pass',
    );
  });
});

describe('transition_fit — is the ramp longer than the cut can carry?', () => {
  const withTransition = (durationSeconds: number): Project =>
    project([
      clip('a', 0, 2),
      clip('b', 2, 4, {
        sourceStart: 2,
        sourceEnd: 4,
        effects: [
          {
            id: 'fx_1',
            type: 'transition',
            params: { kind: 'fade', durationSeconds },
            keyframes: [],
          },
        ],
      }),
    ]);

  it('fails a ramp longer than half the shorter shot, because the engine shortens it silently', () => {
    const found = checkOf(critique(withTransition(1.6)), 'transition_fit');
    expect(found.status).toBe('fail');
    expect(found.detail).toContain('maxTransitionFrames');
    expect(found.detail).toContain('add_transition');
  });

  it('passes a ramp that fits', () => {
    expect(checkOf(critique(withTransition(0.5)), 'transition_fit').status).toBe('pass');
  });

  it('is skipped when there are no transitions', () => {
    expect(checkOf(critique(project([clip('a', 0, 4)])), 'transition_fit').status).toBe('skipped');
  });
});

describe('audio_slam and shot_rhythm — the diagnostic pair', () => {
  const sixShots = Array.from({ length: 6 }, (_, i) =>
    clip(`s${i}`, i * 2, i * 2 + 2, {
      assetId: 'asset_2',
      sourceStart: i * 30,
      sourceEnd: i * 30 + 2,
    }),
  );

  it('shot_rhythm says plainly that it is diagnostic, not repairable', () => {
    const found = checkOf(critique(project(sixShots)), 'shot_rhythm');
    expect(found.status).toBe('warn');
    expect(found.detail).toContain('DIAGNOSTIC ONLY');
    // Pretending it were fixable would produce random re-trimming that satisfies a
    // variance metric and looks worse.
    expect(found.detail).toContain('do not re-trim');
  });

  it('shot_rhythm passes when the shots actually vary', () => {
    const varied = [
      clip('s0', 0, 1),
      clip('s1', 1, 5),
      clip('s2', 5, 6.5),
      clip('s3', 6.5, 13),
      clip('s4', 13, 14),
      clip('s5', 14, 22),
    ];
    expect(checkOf(critique(project(varied)), 'shot_rhythm').status).toBe('pass');
  });

  it('audio_slam is skipped with no separate audio layer, rather than passing', () => {
    const found = checkOf(critique(project(sixShots)), 'audio_slam');
    expect(found.status).toBe('skipped');
    expect(found.detail).toContain('No separate audio layer');
  });

  it('audio_slam warns when picture and sound cut on the same frame everywhere', () => {
    const audioClips = sixShots.map((c, i) => ({
      ...c,
      id: `a${i}`,
      trackId: 'audio_1',
      assetId: 'asset_music',
    }));
    const p = parseProject({
      ...(project(sixShots) as unknown as Record<string, unknown>),
      timeline: {
        tracks: [
          { id: 'video_1', type: 'video', clips: sixShots },
          { id: 'audio_1', type: 'audio', clips: audioClips },
        ],
        revision: 1,
      },
    });
    const found = checkOf(critique(p), 'audio_slam');
    expect(found.status).toBe('warn');
    expect(found.detail).toContain('no J or L cut anywhere');
    // Honestly gated: its repair tool is not reachable from a repair pass, and it says so
    // rather than sending the agent at a call that must refuse.
    expect(found.detail).toContain('Diagnostic only here');
  });

  it('audio_slam passes when something actually leads or trails', () => {
    const audioClips = sixShots.map((c, i) => ({
      ...c,
      id: `a${i}`,
      trackId: 'audio_1',
      assetId: 'asset_music',
      start: (c.start as number) + frame(6),
      end: (c.end as number) + frame(6),
    }));
    const p = parseProject({
      ...(project(sixShots) as unknown as Record<string, unknown>),
      timeline: {
        tracks: [
          { id: 'video_1', type: 'video', clips: sixShots },
          { id: 'audio_1', type: 'audio', clips: audioClips },
        ],
        revision: 1,
      },
    });
    expect(checkOf(critique(p), 'audio_slam').status).toBe('pass');
  });
});

describe('every editorial check is honest about what it cannot do', () => {
  it('never crashes a review on a clip that is missing its effects array', () => {
    // The Critic is what runs when an edit has already gone wrong, which is exactly when a
    // partially-formed clip is most likely and least excusable to crash on. `effects` is
    // required by the schema and absent from plenty of hand-built fixtures; iterating it
    // unguarded turned a whole agent run's report into "clip.effects is not iterable".
    const valid = project([clip('a', 0, 2), clip('b', 2, 4)]);
    const missingEffects = {
      ...valid,
      timeline: {
        ...valid.timeline,
        tracks: valid.timeline.tracks.map((track) => ({
          ...track,
          clips: track.clips.map(({ effects: _dropped, ...rest }) => rest),
        })),
      },
    } as unknown as Project;
    expect(() => critique(missingEffects)).not.toThrow();
  });

  it('reports frames, not seconds, in every editorial threshold it states', () => {
    const report = critique(
      project([clip('a', 0, 6)], { transcript: [{ word: 'hi', start: 4, end: 4.5 }] }),
    );
    expect(checkOf(report, 'dead_air').detail).toMatch(/\d+ frames/);
  });
});
