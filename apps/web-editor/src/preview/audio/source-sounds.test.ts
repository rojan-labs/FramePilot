/** What decoded sound is held, let go of and read again as the playhead moves over the programme. */
import { describe, expect, it, vi } from 'vitest';
import { bytesOf, SourceSounds, type SoundSource } from './source-sounds.js';
import type { SoundStretches } from './sound-stretches.js';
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
    async () => undefined,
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

/** A long stretch as it is decoded: 12 s at a time, `[file, from, to]` each. */
const inPieces = (file: string, from: number, to: number): [string, number, number][] =>
  Array.from({ length: Math.ceil((to - from) / 12) }, (_, i) => [
    file,
    from + i * 12,
    Math.min(to, from + (i + 1) * 12),
  ]);

/** How a file's sound can be had: in stretches, or not for the reason given. */
type Stretched =
  | number
  | 'whole file only'
  | 'breaks when decoded'
  | 'cannot be opened'
  | 'silent'
  /** An MP3 or WAV, decoded whole while everything is kept whole. */
  | { readonly music: number };

/**
 * Files whose sound can be decoded in stretches (a number is their length in seconds). Every
 * decoded sample is its own place in the source, whichever way it was decoded.
 */
function setupStretched(files: Record<string, Stretched>, budgetSeconds: number) {
  const wholeReads: string[] = [];
  /** `[file, from, to]` in source seconds. */
  const decodes: [string, number, number][] = [];
  let mostHeld = 0;
  /** Runs before each stretch is decoded; what it does happens while the decode is running. */
  const during = { decode: (): void => undefined, index: (): void => undefined };
  /** What happened to music files: opened in stretches, and their index read to its end. */
  const music: string[] = [];
  const indexed = new Set<string>();
  const realBuffer = (channels: number, length: number) => {
    const data = Array.from({ length: channels }, () => new Float32Array(length));
    return {
      ...bufferOf(channels, length),
      getChannelData: (c: number) => data[c]!,
      copyToChannel: (from: Float32Array, c: number, at = 0) => data[c]!.set(from, at),
    } as unknown as AudioBuffer;
  };
  const context = {
    sampleRate: RATE,
    createBuffer: realBuffer,
    decodeAudioData: async () => {
      const buffer = realBuffer(2, 100 * RATE);
      buffer.getChannelData(0).forEach((_, n, all) => (all[n] = n));
      return buffer;
    },
  } as unknown as BaseAudioContext;
  const sounds = new SourceSounds(
    () => context,
    async (url) => {
      wholeReads.push(url);
      return new ArrayBuffer(8);
    },
    async (_, url, keptWhole): Promise<SoundStretches | 'no-sound' | 'whole' | undefined> => {
      const file = files[url]!;
      if (typeof file === 'object') {
        if (keptWhole) return 'whole';
        music.push(`${url} opened`);
      }
      if (file === 'whole file only') return undefined;
      if (file === 'silent') return 'no-sound';
      if (file === 'cannot be opened') throw new Error('404');
      return {
        numberOfChannels: 2,
        length:
          (typeof file === 'object' ? file.music : typeof file === 'number' ? file : 100) * RATE,
        ...(typeof file === 'object' && {
          async readIndex(wanted: () => boolean) {
            if (indexed.has(url)) return true;
            during.index();
            await Promise.resolve();
            const done = wanted();
            music.push(
              `${url} index ${done ? 'read' : 'put aside'} after ${decodes.length} decodes`,
            );
            if (done) indexed.add(url);
            return done;
          },
        }),
        async decodeInto(target, at, from, to, wanted) {
          mostHeld = Math.max(mostHeld, sounds.heldBytes + bytesOf(target));
          decodes.push([url, from / RATE, to / RATE]);
          during.decode();
          await Promise.resolve();
          if (file === 'breaks when decoded') throw new Error('Decoding error');
          if (!wanted()) return false;
          const samples = target.getChannelData(0);
          for (let n = 0; n < to - from; n += 1) samples[at + n] = from + n;
          return true;
        },
      };
    },
    () => undefined,
    budgetSeconds * SECOND,
  );
  const place = (sources: Record<string, string>, seconds: number, tooLargeToReadWhole = false) =>
    sounds.setSources(
      new Map(
        Object.entries(sources).map(([id, url]): [string, SoundSource] => [
          id,
          { url, seconds, kind: 'video', tooLargeToReadWhole },
        ]),
      ),
    );
  const follow = async (needs: readonly SoundNeed[], atSec: number): Promise<void> => {
    sounds.follow(needs, atSec);
    await sounds.settled();
  };
  /** The sample held at a source second: its place in the source, or nothing. */
  const sampleAt = (assetId: string, sourceSec: number): number | undefined => {
    const piece = sounds
      .held(assetId)
      ?.pieces.find((p) => p.startSec <= sourceSec && p.endSec > sourceSec);
    return piece?.buffer.getChannelData(0)[Math.round((sourceSec - piece.startSec) * RATE)];
  };
  return {
    sounds,
    wholeReads,
    decodes,
    during,
    music,
    place,
    follow,
    sampleAt,
    mostHeldSeconds: () => mostHeld / SECOND,
  };
}

describe('SourceSounds of files that can be decoded in stretches', () => {
  it('decodes what the clips ahead read and nothing else, and reads no file whole', async () => {
    const { place, follow, decodes, wholeReads, sampleAt } = setupStretched(
      { a: 1000, b: 1000 },
      100,
    );
    place({ a: 'a', b: 'b' }, 1000);
    await follow([plays('a', 0, 20, 500), plays('b', 20, 30, 900)], 0);
    expect(decodes).toEqual([
      ['a', 499.5, 510.5],
      ['a', 510.5, 520.5],
      ['b', 899.5, 910.5],
    ]);
    expect(wholeReads).toEqual([]);
    expect([sampleAt('a', 510), sampleAt('b', 905)]).toEqual([510_000, 905_000]);
  });

  it('never has more than the budget and one stretch in memory through a long recording', async () => {
    const { sounds, place, follow, decodes, sampleAt, mostHeldSeconds } = setupStretched(
      { take: 3600 },
      400,
    );
    place({ take: 'take' }, 3600);
    for (let atSec = 0; atSec < 3600; atSec += 5) {
      await follow([plays('take', 0, 3600)], atSec);
      expect(sampleAt('take', atSec)).toBe(atSec * RATE);
      // One piece: a clip's channel strip would start again at a seam.
      expect(sounds.held('take')!.pieces).toHaveLength(1);
      expect(sounds.heldBytes).toBeLessThanOrEqual(400 * SECOND);
    }
    // What is held beside a new stretch is the last minute and a half, copied into it.
    expect(mostHeldSeconds()).toBeLessThan(500);
    // Nothing is decoded twice.
    const decoded = decodes.reduce((total, [, from, to]) => total + to - from, 0);
    expect(decoded).toBeCloseTo(3600, 0);
    decodes.slice(1).forEach(([, from], i) => expect(from).toBeCloseTo(decodes[i]![2], 6));
  });

  it('keeps every source whole while they fit together', async () => {
    const { place, follow, decodes } = setupStretched({ a: 50, b: 50 }, 100);
    place({ a: 'a', b: 'b' }, 50);
    await follow([plays('a', 0, 5)], 0);
    await follow([plays('b', 0, 5, 40)], 3);
    expect(decodes).toEqual([['a', 0, 5.5], ...inPieces('a', 5.5, 50), ...inPieces('b', 0, 50)]);
  });

  it('decodes the whole file when it cannot be opened in stretches, or breaks', async () => {
    for (const how of ['whole file only', 'cannot be opened', 'breaks when decoded'] as const) {
      const { place, follow, wholeReads, sampleAt } = setupStretched({ [how]: how }, 400);
      place({ cam: how }, 100);
      await follow([plays('cam', 0, 10, 50)], 0);
      expect(sampleAt('cam', 55), how).toBe(55_000);
      await follow([plays('cam', 0, 10, 20)], 5);
      expect(wholeReads, how).toEqual([how]);
    }
  });

  it('plays a file too large to read whole, and never reads it whole when it cannot', async () => {
    const files = {
      long: 5000,
      'whole file only': 'whole file only',
      broken: 'breaks when decoded',
    };
    const { place, follow, wholeReads, sampleAt, sounds } = setupStretched(
      files as Record<string, Stretched>,
      400,
    );
    place({ cam: 'long', old: 'whole file only', bad: 'broken' }, 5000, true);
    await follow([plays('cam', 0, 10, 4000), plays('old', 10, 20), plays('bad', 20, 30)], 0);
    expect(sampleAt('cam', 4005)).toBe(4_005_000);
    expect(wholeReads).toEqual([]);
    expect([sounds.held('old'), sounds.held('bad')]).toEqual([undefined, undefined]);
  });

  it('does not read a file whose index says it has no sound', async () => {
    const { place, follow, wholeReads } = setupStretched({ silent: 'silent' }, 400);
    place({ cam: 'silent' }, 100);
    await follow([plays('cam', 0, 10)], 0);
    expect(wholeReads).toEqual([]);
  });

  it('abandons a stretch the playhead has left', async () => {
    const { sounds, during, place, follow, decodes, sampleAt } = setupStretched(
      { take: 3600 },
      100,
    );
    place({ take: 'take' }, 3600);
    const needs = [plays('take', 0, 3600)];
    during.decode = () => {
      during.decode = () => undefined;
      sounds.follow(needs, 3000);
    };
    await follow(needs, 0);
    expect(decodes.slice(0, 6)).toEqual([
      ['take', 0, 10.5],
      ['take', 2999.5, 3010.5],
      ...inPieces('take', 2969.5, 2999.5),
      ['take', 3010.5, 3022.5],
    ]);
    expect([sampleAt('take', 5), sampleAt('take', 3000)]).toEqual([undefined, 3_000_000]);
  });

  it('keeps the old file’s sound until all the window asks of its replacement is decoded', async () => {
    const { sounds, during, place, follow, sampleAt } = setupStretched(
      { original: 1000, proxy: 1000 },
      100,
    );
    const needs = [plays('cam', 0, 10, 100), plays('cam', 10, 20, 700)];
    place({ cam: 'original' }, 1000);
    await follow(needs, 0);
    place({ cam: 'proxy' }, 1000);
    const heldDuring: (string | undefined)[] = [];
    during.decode = () => void heldDuring.push(sounds.held('cam')?.url);
    await follow(needs, 0);
    expect(heldDuring).toEqual(['original', 'original']);
    expect(sounds.held('cam')?.url).toBe('proxy');
    expect([sampleAt('cam', 105), sampleAt('cam', 705)]).toEqual([105_000, 705_000]);
  });
});

describe('SourceSounds of music files', () => {
  it('decodes one whole, and never opens it in stretches, while everything is kept whole', async () => {
    const { place, follow, wholeReads, decodes, music, sampleAt } = setupStretched(
      { song: { music: 100 }, cam: 200 },
      300,
    );
    place({ song: 'song', cam: 'cam' }, 100);
    await follow([plays('song', 0, 100)], 0);
    // A jump finds it there.
    await follow([plays('song', 0, 100)], 80);
    expect(wholeReads).toEqual(['song']);
    expect(music).toEqual([]);
    expect(decodes.filter(([file]) => file === 'song')).toEqual([]);
    expect(sampleAt('song', 95)).toBe(95_000);
  });

  it('decodes stretches of one too long for the budget, or that does not fit beside the others', async () => {
    for (const files of [
      { song: { music: 1000 } },
      { song: { music: 100 }, other: { music: 100 }, third: { music: 100 } },
    ]) {
      const { place, follow, wholeReads, decodes, sampleAt } = setupStretched(files, 250);
      const names = Object.keys(files);
      place(Object.fromEntries(names.map((name) => [name, name])), 1000);
      await follow([plays('song', 0, 20, 50)], 0);
      expect(wholeReads).toEqual([]);
      expect(decodes[0]).toEqual(['song', 49.5, 60.5]);
      expect(sampleAt('song', 60)).toBe(60_000);
    }
  });

  it('opens one it kept whole in stretches once the project has outgrown the budget', async () => {
    const { place, follow, wholeReads, music, sampleAt } = setupStretched(
      { song: { music: 100 }, take: 3600 },
      150,
    );
    const needs = [plays('song', 0, 100), plays('take', 100, 3000)];
    place({ song: 'song' }, 100);
    await follow([plays('song', 0, 100)], 0);
    place({ song: 'song', take: 'take' }, 3600);
    await follow(needs, 2000);
    await follow(needs, 50);
    expect(sampleAt('song', 55)).toBe(55_000);
    expect(wholeReads).toEqual(['song']);
    expect(music[0]).toBe('song opened');
  });

  it('decodes what plays next before reading the rest of a long one’s index, which a jump puts aside', async () => {
    const { sounds, during, place, follow, decodes, music } = setupStretched(
      { mix: { music: 3600 } },
      100,
    );
    place({ mix: 'mix' }, 3600);
    const needs = [plays('mix', 0, 3600)];
    during.index = () => {
      during.index = () => undefined;
      sounds.follow(needs, 3000);
    };
    await follow(needs, 0);
    expect(decodes.slice(0, 3)).toEqual([
      ['mix', 0, 10.5],
      ['mix', 2999.5, 3010.5],
      ['mix', 2969.5, 2981.5],
    ]);
    expect(music).toEqual([
      'mix opened',
      'mix index put aside after 1 decodes',
      'mix index read after 2 decodes',
    ]);
  });
});

describe('SourceSounds decodes what the programme plays next before the rest of its window', () => {
  /** Two recordings cut together from 1000 s on; `a` alone has minutes in the window. */
  const twoCameras = [
    plays('c', 0, 900),
    plays('a', 1000, 1001.3, 200),
    plays('b', 1001.3, 1003, 700),
    plays('a', 1003, 1200, 203),
  ];

  it('has the second source’s sound before the first source’s minutes are decoded', async () => {
    const { sounds, place, follow, decodes, sampleAt, mostHeldSeconds } = setupStretched(
      { a: 1000, b: 1000, c: 1000 },
      400,
    );
    place({ a: 'a', b: 'b', c: 'c' }, 1000);
    await follow(twoCameras, 0);
    decodes.length = 0;
    await follow(twoCameras, 1000);
    expect(decodes).toEqual([
      ['a', 199.5, 201.8],
      ['a', 202.5, 210.5],
      ['b', 699.5, 702.2],
      ...inPieces('a', 210.5, 400.5),
    ]);
    // The whole window is held in the end, each part of it in one piece.
    expect([sampleAt('a', 200), sampleAt('b', 701), sampleAt('a', 399)]).toEqual([
      200_000, 701_000, 399_000,
    ]);
    expect(sounds.held('a')!.pieces.map((p) => [p.startSec, p.endSec])).toEqual([
      [199.5, 201.8],
      [202.5, 400.5],
    ]);
    expect(sounds.heldBytes).toBeLessThanOrEqual(400 * SECOND);
    // Beside what is held, only the stretch being decoded: the budget is never needed twice.
    expect(mostHeldSeconds()).toBeLessThan(500);
  });

  it('stops the rest of a window when the playhead leaves it, and leads at the new place', async () => {
    const { sounds, during, place, follow, decodes } = setupStretched({ a: 1000, b: 1000 }, 100);
    place({ a: 'a', b: 'b' }, 1000);
    const needs = [plays('a', 0, 500), plays('b', 2000, 2020, 600), plays('a', 2020, 2040, 900)];
    during.decode = () => {
      if (decodes.length === 2) sounds.follow(needs, 2015);
    };
    await follow(needs, 0);
    expect(decodes).toEqual([
      ['a', 0, 10.5],
      // The first piece of 90 s.
      ['a', 10.5, 22.5],
      ['b', 614.5, 620.5],
      ['a', 899.5, 905.5],
      ...inPieces('b', 599.5, 614.5),
      ...inPieces('a', 905.5, 920.5),
    ]);
  });

  it('goes to a playhead that jumped inside a window still being decoded', async () => {
    const { sounds, during, place, follow, decodes } = setupStretched(
      { a: 1000, b: 1000, c: 1000 },
      400,
    );
    place({ a: 'a', b: 'b', c: 'c' }, 1000);
    const needs = [
      plays('a', 0, 20),
      plays('b', 20, 60),
      plays('a', 60, 80, 500),
      plays('a', 80, 100, 800),
      plays('c', 100, 120),
    ];
    during.decode = () => {
      // The second decode is the first of the three `a` still lacks.
      if (decodes.length === 2) sounds.follow(needs, 100);
    };
    await follow(needs, 0);
    expect(decodes).toEqual([
      ['a', 0, 10.5],
      ['a', 10.5, 20.5],
      ['c', 0, 10.5],
      ...inPieces('a', 499.5, 520.5),
      ...inPieces('a', 799.5, 820.5),
      ...inPieces('b', 0, 40.5),
      ['c', 10.5, 20.5],
    ]);
  });

  it('keeps the sound already held around a lead it decodes', async () => {
    const { place, follow, decodes, sampleAt } = setupStretched({ take: 3600 }, 200);
    place({ take: 'take' }, 3600);
    const needs = [plays('take', 0, 3600)];
    await follow(needs, 1000);
    expect(sampleAt('take', 970)).toBe(970_000);
    decodes.length = 0;
    await follow(needs, 965);
    // Only what is before the held sound is decoded: for the playhead, then behind it.
    expect(decodes).toEqual([['take', 964.5, 969.5], ...inPieces('take', 934.5, 964.5)]);
    expect(sampleAt('take', 1050)).toBe(1_050_000);
  });

  it('reads a file that can only be read whole after the leads, unless it plays now', async () => {
    const order = async (needs: readonly SoundNeed[]): Promise<string[]> => {
      const { place, follow, decodes, wholeReads, during } = setupStretched(
        { whole: 'whole file only', a: 1000, b: 1000 },
        400,
      );
      place({ whole: 'whole', a: 'a', b: 'b' }, 100);
      const seen: string[] = [];
      during.decode = () => {
        if (wholeReads.length > 0 && !seen.includes('whole')) seen.push('whole');
        const [url, from, to] = decodes.at(-1)!;
        seen.push(`${url} ${from}-${to}`);
      };
      await follow(needs, 0);
      return seen;
    };
    expect(await order([plays('a', 0, 2), plays('whole', 2, 4), plays('b', 4, 60)])).toEqual([
      'a 0-2.5',
      'b 0-6.5',
      'whole',
      ...inPieces('b', 6.5, 56.5).map(([, from, to]) => `b ${from}-${to}`),
    ]);
    // Music under two shots: the shot on screen first, then the music, then the next shot.
    expect(await order([plays('whole', 0, 60), plays('a', 0, 2), plays('b', 2, 60)])).toEqual([
      'a 0-2.5',
      'whole',
      'b 0-8.5',
      ...inPieces('b', 8.5, 58.5).map(([, from, to]) => `b ${from}-${to}`),
    ]);
  });
});

describe('SourceSounds decodes a long stretch in pieces', () => {
  const uncut = [plays('take', 0, 3600)];
  /** Seconds of sound `decodes` covers, counting any part decoded twice once. */
  const distinctSeconds = (decodes: readonly [string, number, number][]): number => {
    let total = 0;
    let end = 0;
    for (const [, from, to] of [...decodes].sort((a, b) => a[1] - b[1])) {
      total += Math.max(0, to - Math.max(from, end));
      end = Math.max(end, to);
    }
    return total;
  };
  const totalSeconds = (decodes: readonly [string, number, number][]): number =>
    decodes.reduce((total, [, from, to]) => total + to - from, 0);

  it('has the sound at a jump inside the stretch after the piece under way, not the stretch', async () => {
    const { sounds, during, place, follow, decodes, sampleAt } = setupStretched(
      { take: 3600 },
      400,
    );
    place({ take: 'take' }, 3600);
    during.decode = () => {
      if (decodes.length === 3) sounds.follow(uncut, 300);
      expect(sounds.heldBytes).toBeLessThanOrEqual(400 * SECOND);
    };
    await follow(uncut, 0);
    expect(decodes.slice(0, 6)).toEqual([
      ['take', 0, 10.5],
      ['take', 10.5, 22.5],
      ['take', 22.5, 34.5],
      ['take', 299.5, 310.5],
      ['take', 34.5, 46.5],
      ['take', 46.5, 58.5],
    ]);
    // What was decoded before the jump, and for it, is not decoded again.
    expect(totalSeconds(decodes)).toBeCloseTo(distinctSeconds(decodes), 6);
    // One piece, every sample in its place either side of each join.
    expect(sounds.held('take')!.pieces).toHaveLength(1);
    const { buffer } = sounds.held('take')!.pieces[0]!;
    expect(buffer.getChannelData(0).every((sample, n) => sample === n)).toBe(true);
    expect([sampleAt('take', 22.499), sampleAt('take', 22.5), sampleAt('take', 310.5)]).toEqual([
      22_499, 22_500, 310_500,
    ]);
  });

  it('gets through the stretch however often the playhead jumps in it', async () => {
    const { sounds, during, place, follow, decodes } = setupStretched({ take: 3600 }, 400);
    place({ take: 'take' }, 3600);
    during.decode = () => sounds.follow(uncut, (decodes.length * 97) % 300);
    await follow(uncut, 0);
    expect(totalSeconds(decodes)).toBeCloseTo(distinctSeconds(decodes), 6);
    expect(sounds.held('take')!.pieces).toHaveLength(1);
  });

  it('does not stop for a playhead that only plays on', async () => {
    const { sounds, during, place, follow, decodes } = setupStretched({ take: 3600 }, 100);
    place({ take: 'take' }, 3600);
    during.decode = () => sounds.follow(uncut, Math.min(4, decodes.length));
    await follow(uncut, 0);
    // In order to the end: cutting a new lead each second would hand the sound over each time.
    decodes.slice(1).forEach(([, from], i) => expect(from).toBe(decodes[i]![2]));
  });

  it('keeps what is decoded of a stretch when the window moves on over it', async () => {
    const { sounds, during, place, follow, decodes, sampleAt } = setupStretched(
      { take: 3600 },
      100,
    );
    place({ take: 'take' }, 3600);
    during.decode = () => {
      if (decodes.length === 4) sounds.follow(uncut, 60);
    };
    await follow(uncut, 0);
    expect(decodes.slice(3, 7)).toEqual([
      ['take', 34.5, 46.5],
      ['take', 59.5, 70.5],
      ['take', 46.5, 58.5],
      ['take', 58.5, 59.5],
    ]);
    expect(totalSeconds(decodes)).toBeCloseTo(distinctSeconds(decodes), 6);
    expect([sampleAt('take', 20), sampleAt('take', 40)]).toEqual([undefined, 40_000]);
    expect(sounds.heldBytes).toBeLessThanOrEqual(100 * SECOND);
  });

  it('leaves a clip that needs all its sound for a jump to another source, and finishes it after', async () => {
    const { sounds, during, place, follow, decodes, sampleAt } = setupStretched(
      { reversed: 1000, b: 1000 },
      400,
    );
    place({ reversed: 'reversed', b: 'b' }, 1000);
    const needs = [plays('reversed', 0, 40, 0, null), plays('b', 40, 50, 500)];
    during.decode = () => {
      if (decodes.length === 2) sounds.follow(needs, 40);
    };
    await follow(needs, 0);
    expect(decodes).toEqual([
      ['reversed', 0, 12],
      ['reversed', 12, 24],
      ['b', 499.5, 510.5],
      ['reversed', 24, 36],
      ['reversed', 36, 40.5],
    ]);
    expect(sounds.held('reversed')!.pieces).toHaveLength(1);
    expect(sampleAt('reversed', 24)).toBe(24_000);
  });

  it('keeps what is decoded of the rest when a jump needs minutes of another source', async () => {
    const { sounds, during, place, follow, decodes } = setupStretched(
      { a: 1000, reversed: 1000 },
      400,
    );
    place({ a: 'a', reversed: 'reversed' }, 1000);
    const needs = [plays('a', 0, 100), plays('reversed', 100, 200, 0, null)];
    during.decode = () => {
      if (decodes.length === 3) sounds.follow(needs, 100);
    };
    await follow(needs, 0);
    expect(decodes).toEqual([
      ['a', 0, 10.5],
      ...inPieces('a', 10.5, 34.5),
      ...inPieces('reversed', 0, 100.5),
      ...inPieces('a', 34.5, 100.5),
    ]);
    expect(sounds.held('a')!.pieces).toHaveLength(1);
    expect(sounds.held('reversed')!.pieces).toHaveLength(1);
  });

  it('keeps the old file’s sound while a long stretch of its replacement waits for a jump', async () => {
    const { sounds, during, place, follow, decodes, sampleAt } = setupStretched(
      { original: 1000, proxy: 1000, b: 1000 },
      100,
    );
    const needs = [plays('cam', 0, 40, 100), plays('b', 40, 60, 500)];
    place({ cam: 'original' }, 1000);
    await follow(needs, 0);
    place({ cam: 'proxy', b: 'b' }, 1000);
    decodes.length = 0;
    const heldDuring: (string | undefined)[] = [];
    during.decode = () => {
      heldDuring.push(sounds.held('cam')?.url);
      if (decodes.length === 1) sounds.follow(needs, 40);
    };
    await follow(needs, 0);
    expect(decodes.slice(0, 5)).toEqual([
      ['proxy', 99.5, 111.5],
      ['b', 499.5, 510.5],
      ['proxy', 111.5, 123.5],
      ['proxy', 123.5, 135.5],
      ['proxy', 135.5, 140.5],
    ]);
    expect(heldDuring.slice(0, 5)).toEqual(Array(5).fill('original'));
    expect(sounds.held('cam')?.url).toBe('proxy');
    expect(sampleAt('cam', 120)).toBe(120_000);
  });
});
