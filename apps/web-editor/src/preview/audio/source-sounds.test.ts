/** What decoded sound is held, let go of and read again as the playhead moves over the programme. */
import { describe, expect, it, vi } from 'vitest';
import { SourceSounds, type SoundSource } from './source-sounds.js';
import type { SoundNeed } from './sound-window.js';

const RATE = 1000;
/** One second of stereo float32 at {@link RATE}. */
const SECOND = 8000;

const bufferOf = (channels: number, length: number) => ({
  numberOfChannels: channels,
  length,
  sampleRate: RATE,
  duration: length / RATE,
  getChannelData: () => new Float32Array(0),
  copyToChannel: () => undefined,
});

/** The length each file decodes to, or an error for one with no sound. */
type Files = Record<string, { seconds: number; channels?: number } | 'no sound'>;

function setup(files: Files, budgetSeconds: number) {
  const reads: string[] = [];
  let inFlight = 0;
  let mostInFlight = 0;
  const names = Object.keys(files);
  const unreachable = new Set<string>();
  const context = {
    sampleRate: RATE,
    createBuffer: (channels: number, length: number) => bufferOf(channels, length),
    decodeAudioData: async (bytes: ArrayBuffer) => {
      const file = files[names[bytes.byteLength]!]!;
      if (file === 'no sound') throw new Error('Unable to decode audio data');
      return bufferOf(file.channels ?? 2, file.seconds * RATE);
    },
  } as unknown as BaseAudioContext;
  const onChange = vi.fn();
  const sounds = new SourceSounds(
    () => context,
    async (url) => {
      reads.push(url);
      mostInFlight = Math.max(mostInFlight, ++inFlight);
      await Promise.resolve();
      inFlight--;
      if (unreachable.has(url)) throw new Error('404');
      return new ArrayBuffer(names.indexOf(url));
    },
    onChange,
    budgetSeconds * SECOND,
  );
  const place = (sources: Record<string, string>, seconds = 300): void =>
    sounds.setSources(
      new Map(
        Object.entries(sources).map(([id, url]): [string, SoundSource] => [
          id,
          { url, seconds, kind: 'video' },
        ]),
      ),
    );
  const follow = async (needs: readonly SoundNeed[], atSec: number): Promise<void> => {
    sounds.follow(needs, atSec);
    await sounds.settled();
  };
  /** Whether `assetId`'s sound is held at a source second. */
  const has = (assetId: string, sourceSec: number): boolean =>
    (sounds.held(assetId)?.pieces ?? []).some(
      (piece) => piece.startSec <= sourceSec && piece.endSec > sourceSec,
    );
  return { sounds, reads, onChange, unreachable, place, follow, has, most: () => mostInFlight };
}

/** A clip playing `assetId` from source second `sourceStart`, at normal speed. */
const plays = (
  assetId: string,
  start: number,
  end: number,
  sourceStart = 0,
  rate: number | null = 1,
): SoundNeed => ({ assetId, start, end, sourceStart, sourceEnd: sourceStart + end - start, rate });

/** Ten 300 s recordings played whole, one after another. */
const TEN = Array.from({ length: 10 }, (_, i) => `s${i}`);
const tenFiles: Files = Object.fromEntries(TEN.map((id) => [id, { seconds: 300 }]));
const tenSources = Object.fromEntries(TEN.map((id) => [id, id]));
const tenInARow = TEN.map((id, i) => plays(id, i * 300, (i + 1) * 300));

describe('SourceSounds', () => {
  it('keeps every source whole while they fit together', async () => {
    const { sounds, place, follow, reads } = setup(
      { a: { seconds: 100 }, b: { seconds: 100 } },
      200,
    );
    place({ a: 'a', b: 'b' }, 100);
    await follow([plays('a', 0, 5), plays('b', 5, 10)], 0);
    expect(sounds.heldBytes).toBe(200 * SECOND);
    await follow([plays('a', 0, 5, 90), plays('b', 5, 10, 50)], 8);
    expect(reads).toEqual(['a', 'b']);
  });

  it('never holds more than the budget across many long sources, and always has the playhead', async () => {
    const { sounds, place, follow, has } = setup(tenFiles, 400);
    place(tenSources);
    for (let atSec = 0; atSec < 3000; atSec += 1) {
      await follow(tenInARow, atSec);
      expect(sounds.heldBytes).toBeLessThanOrEqual(400 * SECOND);
      expect(has(`s${Math.floor(atSec / 300)}`, atSec % 300)).toBe(true);
    }
  });

  it('reads one file at a time, nearest need first', async () => {
    const { place, follow, reads, most } = setup(tenFiles, 700);
    place(tenSources);
    await follow(tenInARow, 1500);
    expect(reads).toEqual(['s5', 's6', 's7', 's4']);
    expect(most()).toBe(1);
  });

  it('lets go of a source it has left, and decodes it again when sought to', async () => {
    const { sounds, place, follow, has, reads } = setup(tenFiles, 400);
    place(tenSources);
    await follow(tenInARow, 0);
    expect(has('s0', 10)).toBe(true);
    await follow(tenInARow, 2400);
    expect(sounds.held('s0')?.pieces).toEqual([]);
    expect(has('s8', 10)).toBe(true);
    reads.length = 0;
    await follow(tenInARow, 0);
    expect(reads[0]).toBe('s0');
    expect(has('s0', 10)).toBe(true);
  });

  it('does not read again at each cut between long sources', async () => {
    const { place, follow, reads } = setup(tenFiles, 400);
    place(tenSources);
    // 300 s cut every second between ten recordings, 3000 s of files.
    const cuts = Array.from({ length: 300 }, (_, i) =>
      plays(`s${i % 10}`, i, i + 1, Math.floor(i / 10)),
    );
    for (let atSec = 0; atSec < 300; atSec += 1) await follow(cuts, atSec);
    expect(reads).toHaveLength(10);
  });

  it('plays one source longer than the whole budget through, a budget at a time', async () => {
    const { sounds, place, follow, has, reads } = setup({ take: { seconds: 3600 } }, 400);
    place({ take: 'take' }, 3600);
    for (let atSec = 0; atSec < 3600; atSec += 1) {
      await follow([plays('take', 0, 3600)], atSec);
      expect(has('take', atSec)).toBe(true);
      expect(sounds.heldBytes).toBeLessThanOrEqual(400 * SECOND);
    }
    expect(reads).toHaveLength(12);
  });

  it('holds a clip that cannot play in part whole, even over the budget', async () => {
    const { sounds, place, follow, has } = setup({ take: { seconds: 1000 } }, 400);
    place({ take: 'take' }, 1000);
    await follow([plays('take', 0, 1000, 0, null)], 500);
    expect(has('take', 0)).toBe(true);
    expect(has('take', 999)).toBe(true);
    expect(sounds.heldBytes).toBe(1000 * SECOND);
  });

  it('decodes a source an edit brings in ahead of the playhead', async () => {
    const { place, follow, has } = setup({ ...tenFiles, broll: { seconds: 300 } }, 400);
    place({ ...tenSources, broll: 'broll' });
    await follow(tenInARow, 0);
    expect(has('broll', 100)).toBe(false);
    await follow([...tenInARow, plays('broll', 20, 25, 100)], 0);
    expect(has('broll', 100)).toBe(true);
  });

  it('keeps the old file’s sound until its replacement is decoded', async () => {
    const { sounds, place, follow } = setup(
      { original: { seconds: 10 }, proxy: { seconds: 10 } },
      400,
    );
    const needs = [plays('cam', 0, 10)];
    place({ cam: 'original' }, 10);
    await follow(needs, 0);
    place({ cam: 'proxy' }, 10);
    sounds.follow(needs, 0);
    expect(sounds.held('cam')?.url).toBe('original');
    await sounds.settled();
    expect(sounds.held('cam')?.url).toBe('proxy');
  });

  it('keeps the old file’s sound when the replacement has none', async () => {
    const { sounds, place, follow } = setup({ original: { seconds: 10 }, proxy: 'no sound' }, 400);
    place({ cam: 'original' }, 10);
    await follow([plays('cam', 0, 10)], 0);
    place({ cam: 'proxy' }, 10);
    await follow([plays('cam', 0, 10)], 0);
    expect(sounds.held('cam')?.pieces).toHaveLength(1);
  });

  it('reads a file with no sound once, and an unreachable one again after a project change', async () => {
    const { place, follow, reads, unreachable, has } = setup(
      { silent: 'no sound', cam: { seconds: 10 } },
      400,
    );
    const needs = [plays('silent', 0, 10), plays('cam', 10, 20)];
    unreachable.add('cam');
    place({ silent: 'silent', cam: 'cam' }, 10);
    await follow(needs, 0);
    await follow(needs, 5);
    expect(reads).toEqual(['silent', 'cam']);
    unreachable.clear();
    place({ silent: 'silent', cam: 'cam' }, 10);
    await follow(needs, 5);
    expect(reads).toEqual(['silent', 'cam', 'cam']);
    expect(has('cam', 5)).toBe(true);
  });

  it('stays within the budget when a file is longer than the project says', async () => {
    const { sounds, place, follow, has } = setup({ take: { seconds: 1000 } }, 400);
    place({ take: 'take' }, 10);
    await follow([plays('take', 0, 10)], 0);
    expect(sounds.heldBytes).toBeLessThanOrEqual(400 * SECOND);
    expect(has('take', 5)).toBe(true);
  });

  it('says so when sound arrives and when it is let go of', async () => {
    const { place, follow, onChange } = setup(tenFiles, 400);
    place(tenSources);
    await follow(tenInARow, 0);
    const arrived = onChange.mock.calls.length;
    expect(arrived).toBeGreaterThan(0);
    await follow(tenInARow, 1);
    expect(onChange).toHaveBeenCalledTimes(arrived);
    await follow(tenInARow, 2400);
    expect(onChange.mock.calls.length).toBeGreaterThan(arrived);
  });
});
