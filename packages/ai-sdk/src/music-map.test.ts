/** What the model reads about a track: honest about the pulse, and in seconds it can cut on. */
import { describe, expect, it } from 'vitest';
import { freeTrack, musicProject, steadyTrack } from './__fixtures__/music.js';
import { estimateTokens } from './context-builder.js';
import { musicMapReading, parseMusicMap } from './music-map.js';

const unplaced = musicProject([], []);

describe('parseMusicMap', () => {
  it('reads the engine payload and refuses anything else', () => {
    expect(parseMusicMap({ ...steadyTrack(), tempoConfidence: 1 })?.tempoBpm).toBe(100);
    expect(
      parseMusicMap({ assetId: 'm', beats: [{ time: 1, on_grid: true }], bpm: 99 }),
    ).toBeUndefined();
    expect(parseMusicMap('the engine is not running')).toBeUndefined();
  });
});

describe('musicMapReading', () => {
  it('gives the shape of a track that is not placed, in its own seconds', () => {
    const text = musicMapReading(steadyTrack(), unplaced);
    expect(text).toContain('Steady beat, 100 BPM (a beat every 0.6 s). 3 beats to the bar.');
    expect(text).toContain("times are the track's own seconds");
    expect(text).toContain('First bar 0, last 178.2');
    expect(text).toContain('43.2–57.6 peak +3 dB, the loudest');
    expect(text).toContain('Final hit 174.6, sound gone by 176.2');
  });

  it('costs no more for three minutes than the onset list it replaced', () => {
    // 170 tokens is what the old answer cost on a 153 s track of the same shape.
    expect(estimateTokens(musicMapReading(steadyTrack(), unplaced))).toBeLessThanOrEqual(175);
  });

  it('says a free performance has no beat, and what there is to cut to', () => {
    const text = musicMapReading(freeTrack(), unplaced, { start: 0, end: 10 });
    expect(text).toContain('No steady beat');
    expect(text).toContain('hits and the section changes');
    expect(text).toContain('Strongest hits: 1.8 12.6');
    expect(text).not.toMatch(/BPM|Bars start|Beats/);
  });

  it('does not guess which beat starts a bar', () => {
    const text = musicMapReading(steadyTrack({ beatsPerBar: null, downbeats: [] }), unplaced);
    expect(text).toContain('Which beat starts a bar is not clear.');
    expect(text).toContain('First beat 0');
  });

  it('admits a fast tempo may be double the felt one', () => {
    expect(musicMapReading(steadyTrack({ tempoBpm: 150 }), unplaced)).toContain('double its felt');
    expect(musicMapReading(steadyTrack(), unplaced)).not.toContain('double its felt');
  });

  it('uses one clock when the bed plays from its first second at 0', () => {
    const text = musicMapReading(steadyTrack(), musicProject([], [[0, 9, 0]]));
    expect(text).toContain('plays 0–9 at 0–9. The track and the timeline share the same seconds.');
    expect(text).toContain('Bars start at: 0 1.8 3.6 5.4 7.2;');
    expect(text).not.toContain('→');
    // The bed stops long before the track's own ending.
    expect(text).not.toContain('Final hit');
  });

  it('puts every time on the timeline for a bed that was trimmed, moved and split', () => {
    const project = musicProject(
      [],
      [
        [2, 8, 43.2],
        [8, 12, 172.8],
      ],
    );
    const text = musicMapReading(steadyTrack(), project);
    expect(text).toContain('plays 43.2–49.2 at 2–8, 172.8–176.8 at 8–12');
    expect(text).toContain('Bars start at: 2 3.8 5.6 7.4 8 9.8 11.6;');
    expect(text).toContain('43.2–57.6 peak +3 dB, the loudest → 2–8');
    expect(text).toContain('0–7.2 building -5 dB → not used');
    expect(text).toContain('Final hit 9.8, sound gone by 11.4');
  });

  it('follows a bed played at another speed', () => {
    const project = musicProject([], [[0, 6, 0]]);
    const bed = project.timeline.tracks[1]!.clips[0]!;
    Object.assign(bed, { speed: 2, sourceEnd: 12 });
    const text = musicMapReading(steadyTrack(), project);
    expect(text).toContain('plays 0–12 at 0–6 (2× speed)');
    expect(text).toContain('Bars start at: 0 0.9 1.8 2.7');
  });

  it('lists every beat of a stretch, on the timeline clock, with the bars marked', () => {
    const text = musicMapReading(steadyTrack(), musicProject([], [[2, 12, 43.2]]), {
      start: 3,
      end: 6,
    });
    expect(text).toContain('Beats (| starts a bar): 3.2 |3.8 4.4 5 |5.6');
    expect(text).not.toContain('Sections');
    expect(
      musicMapReading(steadyTrack(), musicProject([], [[2, 12, 43.2]]), { start: 50 }),
    ).toContain('No beat falls in that stretch.');
  });

  it('bounds the longest stretch and says where to go on', () => {
    expect(musicMapReading(steadyTrack(), unplaced, { start: 0 })).toContain(
      '… 60 more, ask from a later start',
    );
  });
});
