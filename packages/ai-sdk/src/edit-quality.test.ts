/**
 * The AI-side half of the 2026-09-24 edit-quality pass (plan EQ5–EQ11): what the captured
 * desktop runs of 2026-09-19…23 needed and did not have.
 *
 * - `measure_subject` — where the cut-out subject sits, and where a title reads behind it;
 * - title widths per bundled family (the tool side of the fit lives in `masking.test.ts`);
 * - cutaway transitions — `list_edit_boundaries`, `add_transitions`, `verify_transitions`;
 * - the buried-picture self-check no longer points at the A-roll under a cut-out.
 */
import { describe, expect, it } from 'vitest';
import { applyOperation, type Operation } from '@framepilot/editor-core';
import { parseProject, type Project } from '@framepilot/timeline-schema';
import { getTool } from './tool-registry.js';
import type { ToolContext } from './tool-context.js';
import {
  planSidecarCall,
  subjectLayoutBody,
  unwrapCaptionLegibility,
  unwrapSubjectLayout,
} from './sidecar-executor.js';
import { isMeasuredFont, largestFittingSizePercent, titleDrawnWidthPx } from './overlay-fit.js';
import { TITLE_REFERENCE_FRAME, TITLE_REFERENCE_WIDTHS } from './title-metrics.generated.js';
import { verifyTransitions } from './verify.js';
import { hiddenPictureClips } from './domain-tools/picture-layers.js';
import { transitionsNote } from './domain-tools/transition-planning.js';

/** A 9:16 talking head: the A-roll runs 0–20 s; two b-roll inserts sit over it. */
function talkingHead(): Project {
  const clip = (id: string, trackId: string, assetId: string, start: number, end: number) => ({
    id,
    trackId,
    assetId,
    start,
    end,
    sourceStart: 0,
    sourceEnd: end - start,
    effects: [],
    keyframes: [],
  });
  return parseProject({
    id: 'p',
    name: 'Talking head',
    version: 1,
    fps: 30,
    resolution: { width: 1080, height: 1920 },
    assets: [
      {
        id: 'talk',
        path: 'talk.mp4',
        kind: 'video',
        durationSeconds: 30,
        media: { width: 1920, height: 1080 },
      },
      {
        id: 'phone',
        path: 'phone.mp4',
        kind: 'video',
        durationSeconds: 10,
        media: { width: 1080, height: 1920 },
      },
      {
        id: 'code',
        path: 'code.mp4',
        kind: 'video',
        durationSeconds: 10,
        media: { width: 1080, height: 1920 },
      },
    ],
    timeline: {
      tracks: [
        {
          id: 'broll',
          type: 'video',
          clips: [clip('phone_1', 'broll', 'phone', 4, 6), clip('code_1', 'broll', 'code', 10, 13)],
        },
        { id: 'aroll', type: 'video', clips: [clip('talk_1', 'aroll', 'talk', 0, 20)] },
      ],
    },
    transcript: [],
    aiMemory: {},
    history: [],
  });
}

const ctxOf = (project: Project): ToolContext => ({ project });

function build(name: string, args: Record<string, unknown>, project: Project): Operation[] {
  const tool = getTool(name);
  if (!tool?.buildOps) throw new Error(`no buildOps for ${name}`);
  return tool.buildOps(args, ctxOf(project));
}

describe('measure_subject — the request and the reading', () => {
  it('sends the title in the engine’s own vocabulary, so the box it measures is the one that renders', () => {
    const body = subjectLayoutBody(talkingHead(), {
      clipId: 'talk_1',
      start: 0,
      end: 5,
      text: 'MOTION',
      style: { sizePercent: 11, fontFamily: 'Anton' },
    });
    expect(body).toMatchObject({
      clipId: 'talk_1',
      start: 0,
      end: 5,
      text: 'MOTION',
      textStyle: { fontSizePercent: 11, fontFamily: 'Anton' },
    });
    expect((body.textStyle as Record<string, unknown>).sizePercent).toBeUndefined();
  });

  it('reads as geometry an editor places by: head, face band, width per band, the title answer', () => {
    const outcome = unwrapSubjectLayout({
      clipId: 'talk_1',
      maskId: 'm',
      start: 0,
      end: 5.2,
      samples: 6,
      box: [0.1, 0.05, 0.9, 1],
      reach: [0, 0.02, 1, 1],
      headTop: 0.02,
      shoulders: 0.42,
      bands: Array.from({ length: 10 }, (_, i) => ({
        top: i / 10,
        bottom: (i + 1) / 10,
        widthCovered: i === 0 ? 0.63 : 0.96,
      })),
      textBehind: {
        yPercent: 6.6,
        occluded: 0.46,
        endsVisible: false,
        note: 'Zoom the picture out on this stretch.',
        width: 0.86,
        height: 0.13,
        sizePercent: 11,
        shrunkFrom: 20,
      },
    });
    expect(outcome.status).toBe('completed');
    const reading = (outcome.data as { reading: string }).reading;
    expect(reading).toContain('top of the head at 2%');
    expect(reading).toContain('shoulders at 42% — between the two is the face');
    expect(reading).toContain('0%–10% 63%');
    expect(reading).toContain('fitted from 20%, which ran out of the frame');
    expect(reading).toContain('Zoom the picture out');
  });

  it('says "behind" only when the engine found a placement that reads as behind', () => {
    const layout = (textBehind: Record<string, unknown>) =>
      (
        unwrapSubjectLayout({
          clipId: 'talk_1',
          start: 0,
          end: 1.5,
          samples: 6,
          reach: [0.05, 0.15, 0.85, 1],
          headTop: 0.15,
          bands: [{ top: 0, bottom: 0.1, widthCovered: 0 }],
          textBehind: { width: 0.6, height: 0.1, sizePercent: 9, occluded: 0.25, ...textBehind },
        }).data as { reading: string }
      ).reading;
    // The zoomed-out close-up: the word centred on the speaker, who sits left of centre.
    const behind = layout({
      readsBehind: true,
      endsVisible: true,
      xPercent: 38,
      yPercent: 21,
      note: 'Centred 38% across (on the subject, not the frame)…',
    });
    expect(behind).toContain('xPercent 38, yPercent 21 reads behind the subject (25% covered)');
    // A size the route changed to find a placement is named with the size it was.
    expect(
      layout({
        readsBehind: true,
        endsVisible: true,
        yPercent: 22,
        sizePercent: 14.5,
        resizedFrom: 12,
        note: '…',
      }),
    ).toContain('size 14.5% (changed from 12%, where no position read as behind)');
    // A fallback keeps its ends visible too; it must not be reported as behind.
    const fallback = layout({
      readsBehind: false,
      endsVisible: true,
      xPercent: 50,
      yPercent: 8.2,
      occluded: 0.03,
      note: 'No position reads cleanly as behind: …',
    });
    expect(fallback).not.toContain('reads behind the subject');
    expect(fallback).toContain('the closest is yPercent 8.2 (3% covered)');
  });

  it('refuses to invent a reading from an answer without bands', () => {
    expect(unwrapSubjectLayout({ clipId: 'talk_1' }).status).toBe('failed');
  });
});

describe('titles are fitted to the frame the export draws', () => {
  it('predicts every reference width the engine rasterized, to rounding', () => {
    // TITLE_REFERENCE_WIDTHS are `rasterize_text_overlay` widths written by the same
    // generator as the glyph table; tests/test_title_metrics.py pins the table to the fonts.
    for (const { family, word, size, px } of TITLE_REFERENCE_WIDTHS) {
      const fontPx = Math.floor((TITLE_REFERENCE_FRAME.height * size) / 100);
      const predicted = titleDrawnWidthPx(
        word,
        fontPx,
        family ? { fontFamily: family } : undefined,
      );
      expect(predicted, `${family || 'default'} ${word} ${size}%`).toBeGreaterThanOrEqual(
        px * 0.975,
      );
      expect(predicted, `${family || 'default'} ${word} ${size}%`).toBeLessThanOrEqual(
        px * 1.03 + 2,
      );
    }
  });

  it('lands on the size the engine fitted for the captured title', () => {
    // Live, 2026-09-24: `/analyze/subject-layout` fitted "MOTION" in Anton at 15.6 % of a
    // 1080×1920 frame; the previous family-factor estimate re-shrank it to 13.8 %.
    const frame = { width: 1080, height: 1920 };
    const anton = largestFittingSizePercent('MOTION', 92, frame, { fontFamily: 'Anton' })!;
    expect(anton).toBeGreaterThanOrEqual(15.4);
    expect(anton).toBeLessThanOrEqual(15.7);
    // And a short word in a script face — the old estimate let "WAIT" in Caveat through at
    // 24.4 % when 18.5 % is all that fits — is held inside the frame.
    const caveat = largestFittingSizePercent('WAIT', 92, frame, { fontFamily: 'Caveat' })!;
    expect(caveat).toBeLessThanOrEqual(18.6);
    const drawn = titleDrawnWidthPx('WAIT', Math.floor((1920 * caveat) / 100), {
      fontFamily: 'Caveat',
    });
    expect(drawn).toBeLessThanOrEqual(0.92 * 1080);
  });

  it('never reads a heavier cut narrower than a lighter one', () => {
    const light = titleDrawnWidthPx('MOTION', 200, { fontFamily: 'Montserrat', fontWeight: 400 });
    const heavy = titleDrawnWidthPx('MOTION', 200, { fontFamily: 'Montserrat', fontWeight: 900 });
    expect(heavy).toBeGreaterThan(light);
    expect(isMeasuredFont({ fontFamily: 'Anton' })).toBe(true);
    expect(isMeasuredFont({ fontFamily: 'Not A Font' })).toBe(false);
  });
});

describe('cutaway transitions', () => {
  it('lists where each insert enters and leaves over the A-roll', () => {
    const records = getTool('list_edit_boundaries')?.read?.({}, ctxOf(talkingHead())) as Record<
      string,
      unknown
    >[];
    const cutaways = records.filter((record) => record.cutaway !== undefined);
    expect(cutaways.map((c) => [c.clipId, c.cutaway, c.at, c.beneathClipId])).toEqual([
      ['phone_1', 'in', 4, 'talk_1'],
      ['phone_1', 'out', 6, 'talk_1'],
      ['code_1', 'in', 10, 'talk_1'],
      ['code_1', 'out', 13, 'talk_1'],
    ]);
  });

  it('treats them when asked for a reason, with an exit that can actually leave', () => {
    const project = talkingHead();
    const ops = build('add_transitions', { reason: 'energy', includeCutaways: true }, project);
    const layer = ops.filter((op) => op.type === 'add_layer_transition');
    expect(layer).toHaveLength(4);
    const after = ops.reduce((current, op) => applyOperation(current, op), project.timeline);
    const verified = verifyTransitions({ ...project, timeline: after });
    expect(verified.issues).toEqual([]);
    expect(verified.transitionCount).toBe(4);
  });

  it('keeps them hard on auto, and says why in the result', () => {
    const project = talkingHead();
    const ops = build('add_transitions', { includeCutaways: true }, project);
    expect(ops.filter((op) => op.type === 'add_layer_transition')).toEqual([]);
    const note = transitionsNote('add_transitions', ctxOf(project), { includeCutaways: true });
    expect(note).toContain('4 cutaway edge(s) left as hard cuts');
    expect(note).toContain('cuts in and out on the word');
  });

  it('names the untreated edges instead of reporting "no cuts in scope"', () => {
    // The captured runs: a b-roll-heavy short, "add transitions", and three answers that
    // the edit had only one real cut.
    const note = transitionsNote('add_transitions', ctxOf(talkingHead()), { reason: 'soften' });
    expect(note).not.toContain('no cuts in scope');
    expect(note).toContain('4 cutaway edge(s)');
    expect(note).toContain('includeCutaways');
  });

  it('reports what each treated edge got', () => {
    const note = transitionsNote('add_transitions', ctxOf(talkingHead()), {
      reason: 'energy',
      includeCutaways: true,
    });
    expect(note).toContain('4 cutaway transition(s)');
    expect(note).toContain('into phone_1');
    expect(note).toContain('out of code_1');
  });

  it('flags a layer ramp longer than the insert can hold', () => {
    const project = talkingHead();
    const timeline = applyOperation(project.timeline, {
      type: 'add_layer_transition',
      clipId: 'phone_1',
      edge: 'in',
      kind: 'cross-dissolve',
      durationSeconds: 0.5,
    });
    const stretched = {
      ...timeline,
      tracks: timeline.tracks.map((track) => ({
        ...track,
        clips: track.clips.map((clip) =>
          clip.id !== 'phone_1'
            ? clip
            : {
                ...clip,
                effects: clip.effects.map((effect) =>
                  effect.type === 'transition'
                    ? { ...effect, params: { ...effect.params, durationSeconds: 1.5 } }
                    : effect,
                ),
              },
        ),
      })),
    };
    const verified = verifyTransitions({ ...project, timeline: stretched });
    expect(verified.issues.map((issue) => issue.clipId)).toContain('phone_1');
  });
});

describe('the buried-picture check and a cut-out sandwich', () => {
  it('does not call the A-roll under its own front copy buried', () => {
    const project = talkingHead();
    const sandwich: Project = {
      ...project,
      timeline: {
        ...project.timeline,
        tracks: [
          {
            id: 'talk_1__subject_track',
            type: 'video',
            muted: true,
            clips: [
              {
                ...project.timeline.tracks[1]!.clips[0]!,
                id: 'talk_1__subject',
                trackId: 'talk_1__subject_track',
              },
            ],
          },
          ...project.timeline.tracks,
        ],
      },
    };
    expect(hiddenPictureClips(sandwich).map((clip) => clip.clipId)).not.toContain('talk_1');
  });
});

describe('check_caption_legibility — captions that do not read are named, with the fix', () => {
  it('asks the engine about the working copy, and only for the times given', () => {
    const plan = planSidecarCall(
      { id: 'c1', name: 'check_caption_legibility', arguments: { times: [2, 11] } },
      { project: talkingHead() },
    );
    expect(plan?.route).toBe('/review/caption-legibility');
    expect(plan?.body).toMatchObject({ times: [2, 11] });
    expect((plan?.body as { project: unknown }).project).toBeDefined();
  });

  it('puts the cues that do not read first and says how to fix them on the track', () => {
    // The captured short: off-white letters on a cream shirt, then fine over the b-roll.
    const outcome = unwrapCaptionLegibility({
      threshold: 3,
      cues: [
        {
          time: 10.7,
          clipId: 'cue_b',
          text: 'Hi, my name is Shamra',
          contrast: 4.8,
          fillLuminance: 0.88,
          surroundLuminance: 0.11,
          legible: true,
        },
        {
          time: 0.5,
          clipId: 'cue_a',
          text: 'Today we are\ntalking',
          contrast: 1.31,
          fillLuminance: 0.7,
          surroundLuminance: 0.52,
          legible: false,
        },
        {
          time: 30,
          clipId: '',
          text: '',
          contrast: null,
          fillLuminance: null,
          surroundLuminance: null,
          legible: false,
        },
      ],
    });
    expect(outcome.status).toBe('completed');
    expect(outcome.summary).toBe('1 of 2 sampled caption(s) do not read against the picture');
    const reading = (outcome.data as { reading: string }).reading;
    const lines = reading.split('\n');
    expect(lines[1]).toContain('cue_a "Today we are talking": 1.3:1');
    expect(lines[1]).toContain('does NOT read');
    expect(reading).toContain('30s: no caption was drawn there');
    expect(reading).toContain('outlineColor');
    expect(reading).toContain('background');
  });

  it('says plainly when every sampled cue reads', () => {
    const outcome = unwrapCaptionLegibility({
      threshold: 3,
      cues: [
        {
          time: 1,
          clipId: 'c',
          text: 'ok',
          contrast: 9,
          fillLuminance: 0.9,
          surroundLuminance: 0.05,
          legible: true,
        },
      ],
    });
    expect(outcome.summary).toBe('All 1 sampled caption(s) read against the picture');
    // Just under the bar never prints as the bar.
    const edge = unwrapCaptionLegibility({
      threshold: 3,
      cues: [{ time: 1, clipId: 'c', text: 'x', contrast: 2.996, legible: false }],
    });
    expect((edge.data as { reading: string }).reading).toContain('2.9:1');
    expect((outcome.data as { reading: string }).reading).not.toContain('Fix it');
  });

  it('refuses an answer without its cues', () => {
    expect(unwrapCaptionLegibility({ threshold: 3 }).status).toBe('failed');
  });

  it('reports every cue’s rows and any wider than the frame (run fb90e58d)', () => {
    // Asked twice for "no more than 2 rows", the run could only look at two frames. The
    // layout half covers the whole track: its final state had cues on up to five rows.
    const outcome = unwrapCaptionLegibility({
      threshold: 3,
      cues: [{ time: 1, clipId: 'c', text: 'ok', contrast: 9, legible: true }],
      layout: [
        { time: 0.067, clipId: 'a', text: 'Today we are talking', rows: 3, widthFraction: 0.78 },
        { time: 0.867, clipId: 'b', text: 'about mastering\nmotion design.', rows: 4, widthFraction: 0.86 },
        { time: 5.033, clipId: 'c', text: 'stop scrolling,', rows: 2, widthFraction: 0.91 },
        { time: 8.433, clipId: 'd', text: 'I call this the\nmotion archetype.', rows: 4, widthFraction: 1.33 },
      ],
    });
    expect(outcome.summary).toBe(
      'All 1 sampled caption(s) read against the picture; 4 cue(s) wrap to at most 4 rows, 1 wider than the frame',
    );
    const reading = (outcome.data as { reading: string }).reading;
    expect(reading).toContain('Layout of all 4 cue(s) as the export draws them: 1 on 2 rows, 1 on 3 rows, 2 on 4 rows.');
    expect(reading).toContain('The most is 4: 0.867s "about mastering motion design."; 8.433s "I call this the motion archetype."');
    expect(reading).toContain('8.433s "I call this the motion archetype." at 133% of the width');
  });

  it('does not call captions fine when the export cannot shape their script (issue #172)', () => {
    const project = talkingHead();
    const cue = (id: string, start: number, text: string): unknown => ({
      id,
      assetId: '__caption__',
      trackId: 'caps',
      start,
      end: start + 1,
      sourceStart: 0,
      sourceEnd: 1,
      effects: [],
      keyframes: [],
      captionCue: { text, words: [] },
    });
    const answerFor = (
      text: string,
      engine: { shapesText?: boolean } = {},
    ): ReturnType<typeof unwrapCaptionLegibility> =>
      planSidecarCall(
        { id: 'c1', name: 'check_caption_legibility', arguments: {} },
        {
          project: {
            ...project,
            timeline: {
              ...project.timeline,
              tracks: [
                { id: 'caps', type: 'caption', clips: [cue('a', 1, 'ok'), cue('b', 2.5, text)] },
                ...project.timeline.tracks,
              ],
            },
          } as unknown as Project,
        },
      )!.interpret({
        threshold: 3,
        cues: [{ time: 1, clipId: 'a', text: 'ok', contrast: 9, legible: true }],
        ...engine,
      });
    const hindi = answerFor('नमस्ते');
    expect(hindi.summary).toBe(
      'All 1 sampled caption(s) read against the picture; 1 caption uses letters the export draws wrong',
    );
    expect((hindi.data as { reading: string }).reading).toContain(
      '1 caption uses Devanagari (Hindi, Marathi), first at 2.5s: the exported video draws some',
    );
    expect(answerFor('नमस्ते', { shapesText: false })).toEqual({
      ...hindi,
      data: { ...(hindi.data as object), shapesText: false },
    });
    const shaped = answerFor('नमस्ते', { shapesText: true });
    expect(shaped.summary).toBe('All 1 sampled caption(s) read against the picture');
    expect((shaped.data as { reading: string }).reading).not.toContain('the exported video draws');
    const russian = answerFor('Привет');
    expect(russian.summary).toBe('All 1 sampled caption(s) read against the picture');
    expect((russian.data as { reading: string }).reading).not.toContain('the exported video draws');
  });

  it('adds nothing about layout when the engine sent none', () => {
    const outcome = unwrapCaptionLegibility({
      threshold: 3,
      cues: [{ time: 1, clipId: 'c', text: 'ok', contrast: 9, legible: true }],
    });
    expect(outcome.summary).toBe('All 1 sampled caption(s) read against the picture');
    expect((outcome.data as { reading: string }).reading).not.toContain('Layout of');
  });
});
