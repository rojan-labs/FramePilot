/**
 * The monitor's sound decoded a stretch at a time (`audio/sound-stretches.ts`), against
 * `decodeAudioData` decoding the whole of the same file, in the same browser.
 *
 * Only a real browser has either decoder, and the timing is the point: an AAC file starts with
 * sound the encoder added, which its edit list says to drop, and a packet decoded without the one
 * before it is wrong. An MP3 says it in a tag or not at all, and its packets borrow from several
 * before them. The media (`tests/fixtures/stretch-sound`) rises in pitch, so no part of it
 * is like the part one frame away.
 *
 * Google Chrome, not Playwright's Chromium: that build has no AAC decoder.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';

const HERE = dirname(fileURLToPath(import.meta.url));
const MEDIA = join(HERE, '..', '..', 'fixtures', 'stretch-sound');

test.use({ channel: 'chrome' });

/**
 * 1e-6 is -120 dB. The decoded samples are the same to the bit; what is allowed for is a float
 * rounding of the channel fold and of the sample rate conversion, which starts elsewhere. MP3 is
 * held to the same: both of the browser's decoders give the same bits for it.
 */
const TOLERANCE = 1e-6;

/**
 * Source seconds a stretch runs between; 60 is past the end. A stretch with a time in
 * between is decoded in two pieces that meet there, as the monitor decodes a long one.
 */
const STRETCHES: readonly (readonly number[])[] = [
  [0, 0.5],
  [1.2345, 2.1],
  [0.4, 1.2345, 2.1],
  [2.75, 60],
  [0, 1.7777, 60],
  [3.99, 60],
  [0, 60],
];

/** The rising tone of the fixtures, as `channels` channels of a WAV file written by `write`. */
function toneWav(
  format: { tag: number; bits: number; channels: number; sampleRate: number },
  write: (file: Buffer, sample: number, at: number) => void,
): Buffer {
  const { tag, bits, channels, sampleRate } = format;
  const frames = 4 * sampleRate;
  const sampleBytes = bits / 8;
  const chunk = (id: string, body: Buffer): Buffer => {
    const head = Buffer.alloc(8);
    head.write(id, 0, 'latin1');
    head.writeUInt32LE(body.length, 4);
    return Buffer.concat([head, body, Buffer.alloc(body.length % 2)]);
  };
  const fmt = Buffer.alloc(16);
  fmt.writeUInt16LE(tag, 0);
  fmt.writeUInt16LE(channels, 2);
  fmt.writeUInt32LE(sampleRate, 4);
  fmt.writeUInt32LE(sampleRate * channels * sampleBytes, 8);
  fmt.writeUInt16LE(channels * sampleBytes, 12);
  fmt.writeUInt16LE(bits, 14);
  const data = Buffer.alloc(frames * channels * sampleBytes);
  for (let n = 0; n < frames; n += 1) {
    const t = n / sampleRate;
    for (let c = 0; c < channels; c += 1) {
      // Full scale, so that both ends of the range are met.
      const sample = Math.sin(2 * Math.PI * (300 + 200 * c + 900 * t) * t);
      write(data, sample, (n * channels + c) * sampleBytes);
    }
  }
  // Something of an odd length either side of the sound, as recorders and editors leave.
  const note = chunk('LIST', Buffer.from('INFOabc'));
  const body = [Buffer.from('WAVE'), note, chunk('fmt ', fmt), note, chunk('data', data), note];
  return chunk('RIFF', Buffer.concat(body));
}

const WAVS: Readonly<Record<string, () => Buffer>> = {
  'stereo-44k-16-bit.wav': () =>
    toneWav({ tag: 1, bits: 16, channels: 2, sampleRate: 44_100 }, (file, sample, at) =>
      file.writeInt16LE(Math.round(sample * 32_767.5 - 0.5), at),
    ),
  'mono-48k-24-bit.wav': () =>
    toneWav({ tag: 1, bits: 24, channels: 1, sampleRate: 48_000 }, (file, sample, at) =>
      file.writeIntLE(Math.round(sample * 8_388_607.5 - 0.5), at, 3),
    ),
  'mono-44k-8-bit.wav': () =>
    toneWav({ tag: 1, bits: 8, channels: 1, sampleRate: 44_100 }, (file, sample, at) =>
      file.writeUInt8(Math.round(sample * 127.5 + 127.5), at),
    ),
  'surround-48k-32-bit.wav': () =>
    toneWav({ tag: 1, bits: 32, channels: 6, sampleRate: 48_000 }, (file, sample, at) =>
      file.writeInt32LE(Math.round(sample * 2_147_483_647), at),
    ),
  'stereo-48k-float.wav': () =>
    toneWav({ tag: 3, bits: 32, channels: 2, sampleRate: 48_000 }, (file, sample, at) =>
      file.writeFloatLE(sample, at),
    ),
};

const CASES = [
  { file: 'stereo-48k.mp4', contextRate: 48_000 },
  { file: 'stereo-48k.mp4', contextRate: 44_100 },
  { file: 'mono-44k.mov', contextRate: 44_100 },
  { file: 'mono-44k.mov', contextRate: 48_000 },
  { file: 'surround-48k.mp4', contextRate: 48_000 },
  ...[
    ...Object.keys(WAVS),
    'stereo-44k-vbr.mp3',
    'mono-48k-untagged.mp3',
    'stereo-22k.mp3',
  ].flatMap((file) => [44_100, 48_000].map((contextRate) => ({ file, contextRate }))),
];

for (const { file, contextRate } of CASES) {
  test(`${file} on a ${contextRate} Hz output`, async ({ page }) => {
    const media = WAVS[file]?.() ?? readFileSync(join(MEDIA, file));
    const url = `/stretch-sound/${file}`;
    await page.route(`**${url}`, async (route) => {
      const range = /bytes=(\d+)-(\d+)/.exec(route.request().headers().range ?? '');
      if (!range) return route.fulfill({ body: media });
      const [start, end] = [Number(range[1]), Math.min(Number(range[2]), media.length - 1)];
      return route.fulfill({
        status: 206,
        headers: { 'Content-Range': `bytes ${start}-${end}/${media.length}` },
        body: media.subarray(start, end + 1),
      });
    });
    // Any document on the dev server's origin: a secure context whose module graph resolves.
    await page.goto('/src/preview/audio/channel-strip.ts');
    const result = await page.evaluate(
      async ({ url, contextRate, stretches }) => {
        const load = new Function('path', 'return import(path)') as (
          path: string,
        ) => Promise<Record<string, unknown>>;
        const { openSoundStretches } = (await load('/src/preview/audio/sound-stretches.ts')) as {
          openSoundStretches: (
            ctx: BaseAudioContext,
            url: string,
            keptWhole: boolean,
          ) => Promise<{
            numberOfChannels: number;
            length: number;
            decodeInto(
              target: AudioBuffer,
              at: number,
              from: number,
              to: number,
              wanted: () => boolean,
            ): Promise<boolean>;
          }>;
        };
        const { exportStereoWeights, mixToStereo } = (await load(
          '/src/preview/audio/clip-audio.ts',
        )) as {
          exportStereoWeights: (channels: number) => [number[], number[]] | null;
          mixToStereo: (
            weights: [number[], number[]],
            channels: Float32Array[],
            frames: number,
            stereo: Float32Array[],
          ) => void;
        };
        const ctx = new OfflineAudioContext(2, 1, contextRate);
        const whole = await ctx.decodeAudioData(await (await fetch(url)).arrayBuffer());
        let reference = Array.from({ length: whole.numberOfChannels }, (_, c) =>
          whole.getChannelData(c),
        );
        if (reference.length > 2) {
          const stereo = [new Float32Array(whole.length), new Float32Array(whole.length)];
          mixToStereo(exportStereoWeights(reference.length)!, reference, whole.length, stereo);
          reference = stereo;
        }
        const sound = await openSoundStretches(ctx, url, false);
        const errors: { stretch: string; worst: number; oneFrameLate: number }[] = [];
        for (const seconds of stretches) {
          const frames = seconds.map((sec) =>
            Math.min(sound.length, Math.floor(sec * contextRate)),
          );
          const from = frames[0]!;
          const length = frames.at(-1)! - from;
          const target = ctx.createBuffer(sound.numberOfChannels, length, contextRate);
          for (const [i, end] of frames.slice(1).entries()) {
            await sound.decodeInto(target, frames[i]! - from, frames[i]!, end, () => true);
          }
          let worst = 0;
          let oneFrameLate = 0;
          reference.forEach((channel, c) => {
            const samples = target.getChannelData(c);
            for (let n = 0; n < samples.length; n += 1) {
              worst = Math.max(worst, Math.abs(samples[n]! - channel[from + n]!));
              const late = channel[from + n + 1];
              if (late !== undefined) {
                oneFrameLate = Math.max(oneFrameLate, Math.abs(samples[n]! - late));
              }
            }
          });
          errors.push({ stretch: `${seconds.join('-')} s`, worst, oneFrameLate });
        }
        return {
          errors,
          length: sound.length,
          channels: sound.numberOfChannels,
          expectedLength: whole.length,
          expectedChannels: reference.length,
        };
      },
      { url, contextRate, stretches: STRETCHES },
    );
    expect(result.length).toBe(result.expectedLength);
    expect(result.channels).toBe(result.expectedChannels);
    for (const { stretch, worst, oneFrameLate } of result.errors) {
      expect(worst, stretch).toBeLessThanOrEqual(TOLERANCE);
      // Negative control: sound one frame out of place is far outside the tolerance.
      expect(oneFrameLate, stretch).toBeGreaterThan(0.01);
    }
  });
}
