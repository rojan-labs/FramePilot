/** The Adjust section on a shot with masked corrections over its base grade (#159). */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { JSX } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { MaskLayerSchema, type Effect, type Timeline } from '@framepilot/timeline-schema';
import { useEditor } from '../../../editor/useEditor.js';
import { ColorPanel } from './ColorSection.js';

afterEach(cleanup);

const grade = (id: string, params: Record<string, number>): Effect => ({
  id,
  type: 'color_grade',
  params,
  keyframes: [],
});
const ellipse = (id: string, name: string, effectId: string) =>
  MaskLayerSchema.parse({
    id,
    name,
    kind: 'ellipse',
    cx: 960,
    cy: 400,
    rx: 200,
    ry: 260,
    target: { kind: 'effect', effectId },
  });

const BASE = grade('color__c1__primary', { temperature: 0.2 });
const SKY = grade('c1__grade_2', { exposure: -0.6, highlights: -0.1 });
const FACE = grade('c1__grade_3', { exposure: 0.5 });

function Host({
  effects,
  hideMasks = false,
}: {
  readonly effects: readonly Effect[];
  readonly hideMasks?: boolean;
}): JSX.Element {
  const has = (effect: Effect): boolean => effects.includes(effect);
  const editor = useEditor({
    tracks: [
      {
        id: 'v1',
        type: 'video',
        clips: [
          {
            id: 'c1',
            assetId: 'a1',
            trackId: 'v1',
            start: 0,
            end: 4,
            sourceStart: 0,
            effects,
            masks: [
              ...(has(FACE) ? [ellipse('m_face', 'Face', FACE.id)] : []),
              ...(has(SKY) ? [ellipse('m_sky', '', SKY.id)] : []),
            ].map((mask) => ({ ...mask, enabled: !hideMasks })),
            keyframes: [],
          },
        ],
      },
    ],
  } as unknown as Timeline);
  const clip = editor.state.timeline.tracks[0]!.clips[0]!;
  return (
    <>
      <button type="button" onClick={() => editor.undo()}>
        undo
      </button>
      <output data-testid="grades">
        {JSON.stringify(
          Object.fromEntries(
            clip.effects.map((effect) => [
              effect.id,
              Object.fromEntries(Object.entries(effect.params).filter(([, value]) => value !== 0)),
            ]),
          ),
        )}
      </output>
      <output data-testid="masks">{(clip.masks ?? []).map((mask) => mask.id).join(',')}</output>
      <ColorPanel key={clip.id} editor={editor} clip={clip} />
    </>
  );
}

const grades = (): Record<string, unknown> =>
  JSON.parse(screen.getByTestId('grades').textContent) as Record<string, unknown>;
const button = (name: string): HTMLElement => screen.getByRole('button', { name });
const setExposure = (value: string): void => {
  const field = screen.getByLabelText('exposure');
  fireEvent.change(field, { target: { value } });
  fireEvent.blur(field);
};

describe('masked corrections in the Adjust section', () => {
  it('lists the whole shot and each correction in drawing order, with what it does', () => {
    render(<Host effects={[SKY, FACE, BASE]} />);
    const rows = within(screen.getByRole('list', { name: 'Grades on this shot' })).getAllByRole(
      'listitem',
    );
    expect(rows.map((row) => row.textContent)).toEqual([
      'Whole shotwarmer',
      'Ellipse 2darker, darker highlights',
      'Facebrighter',
    ]);
  });

  it('shows no list on a shot without corrections', () => {
    render(<Host effects={[BASE]} />);
    expect(screen.queryByRole('list', { name: 'Grades on this shot' })).toBeNull();
    expect(screen.getByLabelText('temperature')).toBeTruthy();
  });

  it('removes a correction with its mask, and one undo brings both back', () => {
    render(<Host effects={[BASE, SKY, FACE]} />);
    fireEvent.click(button('Remove correction Ellipse 2'));
    expect(Object.keys(grades())).toEqual([BASE.id, FACE.id]);
    expect(screen.getByTestId('masks').textContent).toBe('m_face');
    fireEvent.click(button('undo'));
    expect(Object.keys(grades())).toEqual([BASE.id, SKY.id, FACE.id]);
    expect(screen.getByTestId('masks').textContent).toBe('m_face,m_sky');
  });

  it('edits the base grade, whoever wrote it, and leaves the corrections alone', () => {
    render(<Host effects={[BASE, SKY]} />);
    setExposure('0.3');
    fireEvent.click(button('Apply adjustments'));
    expect(grades()).toEqual({
      [SKY.id]: SKY.params,
      [BASE.id]: { exposure: 0.3, temperature: 0.2 },
    });
  });

  it('points the same controls at a chosen correction', () => {
    render(<Host effects={[BASE, SKY]} />);
    fireEvent.click(button('Edit Ellipse 1: darker, darker highlights'));
    expect(button('Edit Ellipse 1: darker, darker highlights').getAttribute('aria-pressed')).toBe(
      'true',
    );
    setExposure('-0.9');
    fireEvent.click(button('Apply adjustments'));
    expect(grades()).toEqual({
      [BASE.id]: BASE.params,
      [SKY.id]: { exposure: -0.9, highlights: -0.1 },
    });
  });

  it('says when a correction covers the whole shot because its mask is hidden', () => {
    render(<Host effects={[BASE, SKY]} hideMasks />);
    expect(
      button(
        'Edit Ellipse 1: darker, darker highlights, on the whole shot while its mask is hidden',
      ),
    ).toBeTruthy();
  });

  it('grades the whole shot beside a correction when there is no base yet', () => {
    render(<Host effects={[SKY]} />);
    setExposure('0.2');
    fireEvent.click(button('Apply adjustments'));
    expect(grades()).toEqual({ [SKY.id]: SKY.params, c1__grade: { exposure: 0.2 } });
  });
});
