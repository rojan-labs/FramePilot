import { describe, expect, it, vi } from 'vitest';
import { MAX_RELEASE_NOTES_BYTES, cleanReleaseNotes, fetchReleaseNotes } from './release-notes.js';

/** Copies of the notes files of the two releases before this feature. */
const NOTES_0_1_1 = `## What's new in 0.1.1

A small fix for the preview. Your projects and settings carry over.

- **Finished background removals show in the preview** for footage that is not 30 frames per second.
  Before, the monitor could say "Processing background removal" for a shot that was already done.
  Exports were not affected.
- When a shot really has no cut-out at a moment, the monitor now says "Background not removed at this
  moment".

The [full changelog](https://github.com/rojan-labs/FramePilot/blob/main/CHANGELOG.md) lists
everything.
`;

const NOTES_0_1_0 = `## What's new in 0.1.0

A big update to how the assistant edits, how the editor feels, and how fast long projects run.
Your projects and settings carry over.

**Before you update**

- FramePilot now needs **macOS 13 (Ventura) or newer**.
- A project saved in 0.1.0 can't be opened in 0.0.2. Keep a copy if you might go back.

**The assistant**

- **It checks its own work.** It looks through the finished cut shot by shot, listens for words
  clipped by a cut, and fixes what it finds.
- **It hears music properly.** It gets the tempo, the bars and the quiet and loud parts, and sees
  how far each cut sits from the beat.
- **It can do more with a shot.** Swap the footage in place, take the sound off the picture, or
  let a line run on under the next shot.
- **Pick the model where you type.** Choose the model, and how hard it thinks, in the message box.
- **Edits cost less with Claude**, because far less of the conversation is billed again.

**The editor**

- **Start from a shape.** Pick vertical, square or wide on the home screen, or drop your footage
  there and the project takes its shape and frame rate.
- **Watch the edit happen.** The timeline follows the assistant and lights up what it changes.
- **Correct part of a shot.** Darken a sky or brighten a face on top of the grade.
- **Typewriter text**, and your own saved text styles.
- **A full visual pass**, with a new typeface and calmer menus and dialogs.

**Speed and export**

- **Long projects are much faster to work in** and use far less memory.
- **Exports are faster**, about half the time for an edit with b-roll, a grade and captions in our
  test.
- **Hindi, Arabic, Hebrew and Thai** text now exports the way the preview shows it.
- An export that ends on a fade to black no longer fails at the last step.

The [full changelog](https://github.com/rojan-labs/FramePilot/blob/main/CHANGELOG.md) lists
everything.
`;

describe('cleanReleaseNotes', () => {
  it.each([
    [
      '0.1.1',
      NOTES_0_1_1,
      'A small fix for the preview. Your projects and settings carry over.\n\n- **Finished',
      'now says "Background not removed at this\n  moment".',
    ],
    [
      '0.1.0',
      NOTES_0_1_0,
      'A big update to how the assistant edits,',
      'An export that ends on a fade to black no longer fails at the last step.',
    ],
  ])('keeps only the notes of %s', (_version, file, start, end) => {
    const notes = cleanReleaseNotes(file) ?? '';
    expect(notes.startsWith(start)).toBe(true);
    expect(notes.endsWith(end)).toBe(true);
    expect(file).toContain(notes);
  });

  it('handles Windows line ends and a curly apostrophe', () => {
    const file = '## What\u2019s new in 1.0.0\r\n\r\nOne.\r\n\r\n- Two.\r\n';
    expect(cleanReleaseNotes(file)).toBe('One.\n\n- Two.');
  });

  it('keeps other headings, and a bullet that mentions the changelog', () => {
    const notes = '## Fixes\n\n- The [full changelog](https://x.test) opens again.';
    expect(cleanReleaseNotes(notes)).toBe(notes);
  });

  it('is null when nothing is left', () => {
    expect(cleanReleaseNotes("## What's new in 1.0.0\n")).toBeNull();
  });
});

describe('fetchReleaseNotes', () => {
  const URL = 'https://raw.example/v1.0.0.md';

  it('fetches and trims', async () => {
    const fetchImpl = vi.fn(async () => new Response(NOTES_0_1_1));
    expect(await fetchReleaseNotes(URL, fetchImpl)).toBe(cleanReleaseNotes(NOTES_0_1_1));
  });

  it('cuts an oversized file at a line break', async () => {
    const line = `- ${'\u00e9'.repeat(50)}`;
    const file = Array.from({ length: 1_000 }, () => line).join('\n');
    const notes = (await fetchReleaseNotes(URL, async () => new Response(file))) ?? '';
    expect(Buffer.byteLength(notes)).toBeLessThanOrEqual(MAX_RELEASE_NOTES_BYTES);
    expect(new Set(notes.split('\n'))).toEqual(new Set([line]));
  });

  it('rejects a missing file and gives the request a time limit', async () => {
    const fetchImpl = vi.fn(async (_url: string, _init: RequestInit) => {
      return new Response('', { status: 404 });
    });
    await expect(fetchReleaseNotes(URL, fetchImpl)).rejects.toThrow('HTTP 404');
    expect(fetchImpl.mock.calls[0]?.[1].signal).toBeInstanceOf(AbortSignal);
  });
});
