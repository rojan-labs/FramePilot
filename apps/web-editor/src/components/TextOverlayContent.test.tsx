/**
 * A text overlay typing itself in, as the browser monitor draws it (#152): the words are all laid
 * out from the first frame, and the ones still to come are held in place without being seen.
 */
import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { DEFAULT_TEXT_PARAMS, type TextOverlayParams } from '../editor/patch-builders.js';
import { TextOverlayContent } from './TextOverlayContent.js';

const TYPED: TextOverlayParams = {
  ...DEFAULT_TEXT_PARAMS,
  text: 'Hello you',
  reveal: { kind: 'typewriter', durationSeconds: 1 },
};

/** What `at` seconds into a clip of `duration` shows, and what it holds back. */
function drawn(params: TextOverlayParams, at: number, duration = 4) {
  const { container } = render(
    <TextOverlayContent params={params} at={{ timeInClip: at, duration }} />,
  );
  const hidden = [...container.querySelectorAll<HTMLElement>('span')].filter(
    (span) => span.style.visibility === 'hidden',
  );
  return {
    all: container.textContent,
    held: hidden.map((span) => span.textContent),
    node: container,
  };
}

describe('TextOverlayContent typing itself in', () => {
  it('shows the characters typed so far and holds the place of the rest', () => {
    // 8 visible characters over 1 s: 6 of them at 0.75 s, so "Hello y".
    expect(drawn(TYPED, 0.75)).toMatchObject({ all: 'Hello you', held: ['ou'] });
    expect(drawn(TYPED, 0)).toMatchObject({ all: 'Hello you', held: ['Hello you'] });
  });

  it('is the plain text from the end of the reveal on, and without a clock', () => {
    const plain = render(
      <TextOverlayContent params={{ ...DEFAULT_TEXT_PARAMS, text: 'Hello you' }} />,
    );
    expect(drawn(TYPED, 1).node.innerHTML).toBe(plain.container.innerHTML);
    const untimed = render(<TextOverlayContent params={TYPED} />);
    expect(untimed.container.innerHTML).toBe(plain.container.innerHTML);
  });

  it('types for at most half its clip', () => {
    // A 1 s clip leaves half a second for a 1 s reveal: 4 of 8 characters at 0.25 s.
    expect(drawn(TYPED, 0.25, 1).held).toEqual(['o you']);
    expect(drawn(TYPED, 0.5, 1).held).toEqual([]);
  });

  it('types a lockup line by line, in reading order', () => {
    const lockup: TextOverlayParams = {
      ...TYPED,
      text: 'Big\nnews',
      typography: { lines: [{ scale: 1 }, { scale: 0.5 }] },
    };
    // 7 characters over 1 s: 4 at 0.5 s, the first line and one letter of the second.
    const { node, held } = drawn(lockup, 0.5);
    const lines = [...node.querySelectorAll('.text-overlay-line')].map((line) => line.textContent);
    expect(lines).toEqual(['Big', 'news']);
    expect(held).toEqual(['ews']);
  });
});
