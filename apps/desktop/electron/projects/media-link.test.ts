import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  linkMediaFile,
  MediaLinkError,
  mediaStatus,
  nodeMediaLinkIO,
  offlineAssetIds,
  readAssetBytes,
  relinkOfflineMedia,
  type MediaLinkIO,
  type RelinkDependencies,
} from './media-link.js';

/** A projects root and a "card" folder outside it, both real paths. */
function tree(): { root: string; card: string; media: string } {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'fp-media-link-')));
  const root = path.join(dir, 'projects');
  const card = path.join(dir, 'card');
  mkdirSync(root);
  mkdirSync(card);
  return { root, card, media: path.join(root, 'media', 'p1') };
}

const io = (removable = false): MediaLinkIO => nodeMediaLinkIO(async () => removable);

function footage(dir: string, name: string, bytes = 'clip'): string {
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  writeFileSync(file, bytes);
  return file;
}

describe('linkMediaFile', () => {
  it('links an original outside the projects folder instead of copying it', async () => {
    const { root, card, media } = tree();
    const original = footage(card, 'A001.mov');

    const placed = await linkMediaFile(root, 'p1', original, io());

    expect(placed).toEqual({ path: 'media/p1/A001.mov', placement: 'linked' });
    expect(lstatSync(path.join(media, 'A001.mov')).isSymbolicLink()).toBe(true);
    expect(readlinkSync(path.join(media, 'A001.mov'))).toBe(original);
  });

  it('returns the existing link when the same file is imported again', async () => {
    const { root, card, media } = tree();
    const original = footage(card, 'A001.mov');
    await linkMediaFile(root, 'p1', original, io());

    const again = await linkMediaFile(root, 'p1', original, io());

    expect(again).toEqual({ path: 'media/p1/A001.mov', placement: 'linked' });
    expect(readdirSync(media)).toEqual(['A001.mov']);
  });

  it('copies from removable media, which is gone once ejected', async () => {
    const { root, card, media } = tree();
    const original = footage(card, 'A001.mov', 'card bytes');

    const placed = await linkMediaFile(root, 'p1', original, io(true));

    expect(placed).toEqual({ path: 'media/p1/A001.mov', placement: 'copied' });
    expect(lstatSync(path.join(media, 'A001.mov')).isSymbolicLink()).toBe(false);
    expect(readFileSync(path.join(media, 'A001.mov'), 'utf8')).toBe('card bytes');
    expect(readdirSync(media)).toEqual(['A001.mov']);
  });

  it('copies when the OS refuses a link', async () => {
    const { root, card, media } = tree();
    const original = footage(card, 'A001.mov');
    const refusing: MediaLinkIO = {
      ...io(),
      symlink: () => Promise.reject(Object.assign(new Error('EPERM'), { code: 'EPERM' })),
    };

    const placed = await linkMediaFile(root, 'p1', original, refusing);

    expect(placed.placement).toBe('copied');
    expect(lstatSync(path.join(media, 'A001.mov')).isFile()).toBe(true);
  });

  it('uses a file already inside the projects folder where it is', async () => {
    const { root } = tree();
    const inside = footage(path.join(root, 'exports'), 'cut.mp4');

    const placed = await linkMediaFile(root, 'p1', inside, io());

    expect(placed).toEqual({ path: 'exports/cut.mp4', placement: 'in-place' });
  });

  it('never takes the name of an offline clip', async () => {
    const { root, card, media } = tree();
    mkdirSync(media, { recursive: true });
    symlinkSync(path.join(card, 'moved-away.mov'), path.join(media, 'A001.mov'));
    const other = footage(path.join(card, 'B'), 'A001.mov');

    const placed = await linkMediaFile(root, 'p1', other, io());

    expect(placed.path).toBe('media/p1/A001_2.mov');
    expect(readlinkSync(path.join(media, 'A001.mov'))).toBe(path.join(card, 'moved-away.mov'));
  });

  it.each([
    ['a relative path', 'clip.mp4', 'could not tell where'],
    ['a document', '/tmp/notes.txt', 'not a video, audio or image'],
    ['a missing file', '/no/such/clip.mp4', 'could not be found'],
  ])('refuses %s', async (_label, source, message) => {
    const { root } = tree();

    await expect(linkMediaFile(root, 'p1', source, io())).rejects.toThrow(MediaLinkError);
    await expect(linkMediaFile(root, 'p1', source, io())).rejects.toThrow(message);
  });

  it('refuses a folder named like a clip', async () => {
    const { root, card } = tree();
    mkdirSync(path.join(card, 'CLIP.MOV'));

    await expect(linkMediaFile(root, 'p1', path.join(card, 'CLIP.MOV'), io())).rejects.toThrow(
      'not a file',
    );
  });
});

describe('mediaStatus', () => {
  it('reports each path as online or offline, with where a link last pointed', async () => {
    const { root, card, media } = tree();
    footage(media, 'copy.mp4');
    const original = footage(card, 'linked.mov');
    symlinkSync(original, path.join(media, 'linked.mov'));
    symlinkSync(path.join(card, 'gone.mov'), path.join(media, 'gone.mov'));

    const entries = await mediaStatus(
      root,
      root,
      [
        'media/p1/copy.mp4',
        'media/p1/linked.mov',
        'media/p1/gone.mov',
        'media/p1/deleted.mp4',
        '../outside.mp4',
        'blob:http://localhost/1',
      ],
      io(),
    );

    expect(entries).toEqual([
      { path: 'media/p1/copy.mp4', online: true, linkedTo: null },
      { path: 'media/p1/linked.mov', online: true, linkedTo: original },
      { path: 'media/p1/gone.mov', online: false, linkedTo: path.join(card, 'gone.mov') },
      { path: 'media/p1/deleted.mp4', online: false, linkedTo: null },
      { path: '../outside.mp4', online: false, linkedTo: null },
      { path: 'blob:http://localhost/1', online: true, linkedTo: null },
    ]);
  });
});

describe('relinkOfflineMedia', () => {
  /** Durations by REAL path; the probe sees the trial link and follows it. */
  function deps(
    chosen: string | undefined,
    durations: Record<string, number>,
  ): RelinkDependencies & { titles: string[]; defaults: (string | undefined)[] } {
    const titles: string[] = [];
    const defaults: (string | undefined)[] = [];
    return {
      titles,
      defaults,
      chooseFile: async (title, defaultPath) => {
        titles.push(title);
        defaults.push(defaultPath);
        return chosen;
      },
      probeDuration: async (absolutePath) => durations[await realpath(absolutePath)] ?? null,
    };
  }

  /** Three clips linked from `card/DAY1`, which the editor then moves to `ssd/DAY1`. */
  function movedShoot() {
    const { root, card, media } = tree();
    const day1 = path.join(card, 'DAY1');
    const a = footage(day1, 'A001.mov');
    const b = footage(path.join(day1, 'B'), 'B001.mov');
    const c = footage(day1, 'C001.mov');
    mkdirSync(media, { recursive: true });
    for (const file of [a, b, c]) symlinkSync(file, path.join(media, path.basename(file)));
    const ssd = path.join(path.dirname(card), 'ssd');
    mkdirSync(ssd);
    renameSync(day1, path.join(ssd, 'DAY1'));
    const moved = (file: string) => path.join(ssd, 'DAY1', path.relative(day1, file));
    return { root, media, day1, a: moved(a), b: moved(b), c: moved(c) };
  }

  const clip = (name: string, durationSeconds = 10) => ({
    path: `media/p1/${name}`,
    kind: 'video' as const,
    durationSeconds,
  });

  it('repoints the link in place and brings the other clips from that shoot back too', async () => {
    const { root, media, day1, a, b, c } = movedShoot();
    const host = deps(a, { [a]: 10, [b]: 10, [c]: 10.2 });

    const result = await relinkOfflineMedia(
      root,
      root,
      clip('A001.mov'),
      [clip('B001.mov'), clip('C001.mov')],
      io(),
      host,
    );

    expect(result).toEqual({
      ok: true,
      relinked: ['media/p1/A001.mov', 'media/p1/B001.mov', 'media/p1/C001.mov'],
    });
    expect(readlinkSync(path.join(media, 'A001.mov'))).toBe(a);
    expect(readlinkSync(path.join(media, 'B001.mov'))).toBe(b);
    expect(readlinkSync(path.join(media, 'C001.mov'))).toBe(c);
    expect(host.titles).toEqual(['Relink "A001.mov"']);
    expect(host.defaults).toEqual([day1]);
    expect(readdirSync(media).sort()).toEqual(['A001.mov', 'B001.mov', 'C001.mov']);
  });

  it('refuses a file of another length and leaves the clip offline', async () => {
    const { root, media, a } = movedShoot();
    const before = readlinkSync(path.join(media, 'A001.mov'));

    const result = await relinkOfflineMedia(
      root,
      root,
      clip('A001.mov', 45),
      [],
      io(),
      deps(a, { [a]: 12 }),
    );

    expect(result).toEqual({
      ok: false,
      error: '"A001.mov" is 12.0 s long, but the clip is 45.0 s. Choose the original file.',
    });
    expect(readlinkSync(path.join(media, 'A001.mov'))).toBe(before);
    expect(readdirSync(media).sort()).toEqual(['A001.mov', 'B001.mov', 'C001.mov']);
  });

  it('skips a sibling whose file there is a different clip', async () => {
    const { root, a, b } = movedShoot();

    const result = await relinkOfflineMedia(
      root,
      root,
      clip('A001.mov'),
      [clip('B001.mov')],
      io(),
      deps(a, { [a]: 10, [b]: 99 }),
    );

    expect(result).toEqual({ ok: true, relinked: ['media/p1/A001.mov'] });
  });

  it('reports a cancelled dialog without touching anything', async () => {
    const { root, media } = movedShoot();
    const before = readlinkSync(path.join(media, 'A001.mov'));

    const result = await relinkOfflineMedia(
      root,
      root,
      clip('A001.mov'),
      [],
      io(),
      deps(undefined, {}),
    );

    expect(result).toEqual({ ok: false, cancelled: true, error: 'Relink cancelled.' });
    expect(readlinkSync(path.join(media, 'A001.mov'))).toBe(before);
  });

  it('refuses a picture for a video clip', async () => {
    const { root, media } = movedShoot();
    const still = footage(path.dirname(media), 'still.jpg');

    const result = await relinkOfflineMedia(
      root,
      root,
      clip('A001.mov'),
      [],
      io(),
      deps(still, {}),
    );

    expect(result).toEqual({
      ok: false,
      error: '"still.jpg" is a picture. Choose the original video file.',
    });
  });

  it('reconnects a deleted copy by linking at its path', async () => {
    const { root, card, media } = tree();
    mkdirSync(media, { recursive: true });
    const found = footage(card, 'interview.mp4');

    const result = await relinkOfflineMedia(
      root,
      root,
      clip('interview.mp4', 30),
      [],
      io(),
      deps(found, { [found]: 30 }),
    );

    expect(result).toEqual({ ok: true, relinked: ['media/p1/interview.mp4'] });
    expect(readlinkSync(path.join(media, 'interview.mp4'))).toBe(found);
  });

  it('will not relink a clip that is online', async () => {
    const { root, media } = tree();
    footage(media, 'copy.mp4');

    const result = await relinkOfflineMedia(
      root,
      root,
      clip('copy.mp4'),
      [],
      io(),
      deps('/x.mp4', {}),
    );

    expect(result).toEqual({ ok: false, error: 'That clip is not offline.' });
  });
});

describe('offlineAssetIds', () => {
  it('returns the ids of the assets whose files are gone, for the AI run', async () => {
    const { root, card, media } = tree();
    footage(media, 'copy.mp4');
    symlinkSync(path.join(card, 'gone.mov'), path.join(media, 'gone.mov'));

    const ids = await offlineAssetIds(
      root,
      root,
      [
        { id: 'a_copy', path: 'media/p1/copy.mp4' },
        { id: 'a_gone', path: 'media/p1/gone.mov' },
      ],
      io(),
    );

    expect(ids).toEqual(['a_gone']);
  });
});

describe('readAssetBytes', () => {
  it('reads a linked clip from its original, for a hosted transcription upload', async () => {
    const { root, card, media } = tree();
    mkdirSync(media, { recursive: true });
    symlinkSync(footage(card, 'interview.m4a', 'speech'), path.join(media, 'interview.m4a'));

    const bytes = await readAssetBytes(
      root,
      path.join(root, 'p1.fp.json'),
      'media/p1/interview.m4a',
    );

    expect(Buffer.from(bytes).toString()).toBe('speech');
  });

  it('refuses a link planted to reach a non-media file', async () => {
    const { root, card, media } = tree();
    mkdirSync(media, { recursive: true });
    symlinkSync(footage(card, 'id_rsa', 'key'), path.join(media, 'voice.m4a'));

    await expect(
      readAssetBytes(root, path.join(root, 'p1.fp.json'), 'media/p1/voice.m4a'),
    ).rejects.toThrow(/escapes sandbox/);
  });
});
