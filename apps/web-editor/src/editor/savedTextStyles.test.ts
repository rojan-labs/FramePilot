import { beforeEach, describe, expect, it } from 'vitest';
import { getTextOverlayStyle } from '@framepilot/timeline-schema/text-overlay-styles';
import { textOverlayStyleForDrop } from '../components/OverlaysPanel.js';
import { DEFAULT_TEXT_PARAMS } from './patch-builders.js';
import { coerceSavedTextStyles, textStyleFromOverlay } from './savedTextStyles.js';

const STORE = 'framepilot.view.textSavedStyles';
const params = { ...DEFAULT_TEXT_PARAMS, text: 'Hello', color: '#ff8800' };

describe('saved text styles', () => {
  beforeEach(() => globalThis.localStorage.removeItem(STORE));

  it('round-trips through storage', () => {
    const style = textStyleFromOverlay(params, []);
    expect(style).toMatchObject({ label: 'Style 1', sampleText: 'Hello' });
    expect(coerceSavedTextStyles(JSON.parse(JSON.stringify([style])))).toEqual([style]);
  });

  it('never reuses a name that is taken', () => {
    const second = { ...textStyleFromOverlay(params, []), label: 'Style 2' };
    expect(textStyleFromOverlay(params, [second]).label).toBe('Style 3');
  });

  it('drops a damaged entry and keeps the rest', () => {
    const good = textStyleFromOverlay(params, []);
    const damaged = [
      null,
      { ...good, id: 'heading' },
      { ...good, look: { ...good.look, fontSizePercent: 'big' } },
      { ...good, look: { ...good.look, typography: { letterSpacing: 'wide' } } },
    ];
    expect(coerceSavedTextStyles([...damaged, good])).toEqual([good]);
    expect(coerceSavedTextStyles('nope')).toBeUndefined();
  });

  it('resolves a dragged saved style, and falls back for one that is gone', () => {
    const style = textStyleFromOverlay(params, []);
    globalThis.localStorage.setItem(STORE, JSON.stringify([style]));
    expect(textOverlayStyleForDrop(style.id)).toEqual(style);
    expect(textOverlayStyleForDrop('saved-gone')).toBe('heading');
    expect(getTextOverlayStyle(style.id)).toBeUndefined();
  });
});
