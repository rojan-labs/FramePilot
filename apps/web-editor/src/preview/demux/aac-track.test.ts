/** What the index of a real MP4 says of its sound track (`tests/fixtures/stretch-sound`). */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseAudioSpecificConfig, readMp4Sound, type AacTrack } from './aac-track.js';

const MEDIA = join(__dirname, '../../../../../tests/fixtures/stretch-sound');

const fixture = (name: string): Buffer => Buffer.from(readFileSync(join(MEDIA, name)));

function readerOf(file: Buffer) {
  const reads: [number, number][] = [];
  return {
    reads,
    size: file.length,
    read: async (start: number, end: number) => {
      reads.push([start, end]);
      return new Uint8Array(file.subarray(start, end)).buffer;
    },
  };
}

const soundOf = (file: Buffer) => readMp4Sound(readerOf(file));

/** Offset of the sound track's edit list entry: its length, then where in the media it starts. */
const editEntry = (file: Buffer): number => file.lastIndexOf('elst') + 12;

describe('readMp4Sound', () => {
  it('finds the packets, the format and the sound past the encoder’s delay', async () => {
    const file = fixture('stereo-48k.mp4');
    const track = (await soundOf(file)) as AacTrack;
    expect(track.config).toMatchObject({
      codec: 'mp4a.40.2',
      sampleRate: 48_000,
      numberOfChannels: 2,
    });
    expect([...track.config.description.slice(0, 2)]).toEqual([0x11, 0x90]);
    expect([track.firstFrame, track.frameCount]).toEqual([1024, 192_000]);
    expect(track.offsets).toHaveLength(189);
    expect(track.sizes).toHaveLength(189);
    expect([track.firstToDecode(0), track.firstToDecode(100)]).toEqual([0, 99]);
  });

  it('finds them in a QuickTime file, which nests the format', async () => {
    const track = (await soundOf(fixture('mono-44k.mov'))) as AacTrack;
    expect(track.config).toMatchObject({ sampleRate: 44_100, numberOfChannels: 1 });
    expect([track.firstFrame, track.frameCount]).toEqual([1024, 176_400]);
  });

  it('takes the played stretch from the edit list, and all of the sound without one', async () => {
    const trimmed = fixture('stereo-48k.mp4');
    trimmed.writeUInt32BE(48_000, editEntry(trimmed));
    trimmed.writeInt32BE(2112, editEntry(trimmed) + 4);
    expect(await soundOf(trimmed)).toMatchObject({ firstFrame: 2112, frameCount: 48_000 });

    // Silence before the sound: `decodeAudioData` starts with the sound.
    const delayed = fixture('stereo-48k.mp4');
    delayed.writeInt32BE(-1, editEntry(delayed) + 4);
    expect(await soundOf(delayed)).toMatchObject({ firstFrame: 0, frameCount: 189 * 1024 - 512 });
  });

  it('says so when the file has no sound track', async () => {
    const silent = fixture('stereo-48k.mp4');
    silent.write('text', silent.indexOf('soun'));
    expect(await soundOf(silent)).toBe('none');
  });

  it('leaves to decodeAudioData what it cannot time', async () => {
    const wav = Buffer.concat([Buffer.from('RIFF\0\0\0\0WAVEfmt '), Buffer.alloc(100)]);
    expect(await soundOf(wav)).toBe('unsupported');

    const highEfficiency = fixture('stereo-48k.mp4');
    highEfficiency[highEfficiency.indexOf(Buffer.from([0x11, 0x90, 0x56]))] = 0x29;
    expect(await soundOf(highEfficiency)).toBe('unsupported');

    // iTunes states the encoder's padding in a tag. The index is the last box of the fixture.
    const itunes = fixture('stereo-48k.mp4');
    const moov = itunes.lastIndexOf('moov') - 4;
    const tag = Buffer.from('\0\0\0\x20udta\0\0\0\x18name\0\0\0\0iTunSMPB 840', 'latin1');
    itunes.writeUInt32BE(itunes.readUInt32BE(moov) + tag.length, moov);
    expect(await soundOf(Buffer.concat([itunes, tag]))).toBe('unsupported');
  });
});

describe('parseAudioSpecificConfig', () => {
  it('reads plain AAC-LC and nothing else', () => {
    expect(parseAudioSpecificConfig(Uint8Array.of(0x12, 0x10))).toEqual({
      sampleRate: 44_100,
      numberOfChannels: 2,
    });
    expect(parseAudioSpecificConfig(Uint8Array.of(0x11, 0xb0))).toEqual({
      sampleRate: 48_000,
      numberOfChannels: 6,
    });
    // SBR stated first; packets of 960 frames; channels described elsewhere; no bytes.
    expect(parseAudioSpecificConfig(Uint8Array.of(0x2b, 0x11))).toBeUndefined();
    expect(parseAudioSpecificConfig(Uint8Array.of(0x11, 0x94))).toBeUndefined();
    expect(parseAudioSpecificConfig(Uint8Array.of(0x11, 0x80))).toBeUndefined();
    expect(parseAudioSpecificConfig(new Uint8Array(0))).toBeUndefined();
  });
});
