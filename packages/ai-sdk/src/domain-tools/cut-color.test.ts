/** One reading of the whole cut's colour: what it covers, what it says, and what may reuse it. */
import { describe, expect, it } from 'vitest';
import type { ColorMeasurement } from '@framepilot/editor-core';
import { parseProject, type Project } from '@framepilot/timeline-schema';
import { EvidenceStore } from '../kernel/evidence-store.js';
import type { TemporalEvidenceAcquirer } from '../temporal-evidence-client.js';
import type { ToolContext } from '../tool-context.js';
import { cutColorTable, readCutColor } from './cut-color.js';
import { readColorOnScreen } from './solved-color.js';

const MEDIA = { width: 1920, height: 1080 };

interface Placed {
  readonly id: string;
  readonly start: number;
  readonly end: number;
  readonly assetId?: string;
}

/** Front track first, one asset per clip unless a clip names its own. */
function project(...tracks: readonly (readonly Placed[])[]): Project {
  const assetOf = (clip: Placed): string => clip.assetId ?? `${clip.id}_file`;
  return parseProject({
    id: 'cut_color',
    name: 'Cut colour fixture',
    version: 1,
    fps: 30,
    resolution: MEDIA,
    assets: [...new Set(tracks.flat().map(assetOf))].map((id) => ({
      id,
      path: `${id}.mp4`,
      kind: 'video',
      durationSeconds: 60,
      media: MEDIA,
    })),
    timeline: {
      revision: 4,
      tracks: tracks.map((clips, index) => ({
        id: `v${String(index)}`,
        type: 'video',
        clips: clips.map((clip) => ({
          id: clip.id,
          assetId: assetOf(clip),
          trackId: `v${String(index)}`,
          start: clip.start,
          end: clip.end,
          sourceStart: 0,
          sourceEnd: clip.end - clip.start,
          effects: [],
          keyframes: [],
        })),
      })),
    },
    transcript: [],
    aiMemory: {},
    history: [],
  });
}

/** Light in stops from mid-grey, and a cast in points of warmth and magenta. */
const facts = (stops: number, warm = 0, magenta = 0): ColorMeasurement => {
  const code = (light: number): number => (16 + 219 * light) / 255;
  const light = 0.3 * 2 ** stops;
  const half = 128 / 2 / 100;
  return {
    luma: { mean: code(light), p10: code(light / 2), p90: code(light * 1.5) },
    chroma: {
      uMean: 128 + (magenta - warm) * half,
      vMean: 128 + (magenta + warm) * half,
      satMean: 0.2,
    },
    warmth: warm / 100,
    contrastIdx: code(light * 1.5) - code(light / 2),
  };
};

const SETTINGS = {
  identity: 'temporal-evidence:480x270@30:captions=false',
  presetId: 'temporal-evidence',
  width: 480,
  height: 270,
  fps: 30,
  burnCaptions: false,
};

/** `reading` with greys in the mids that lean this many points. */
const withGreys = (reading: ColorMeasurement, warm: number, magenta: number): ColorMeasurement => ({
  ...reading,
  neutrals: [{ zone: 'mids', warmth: warm / 100, greenMagenta: magenta / 100, coverage: 0.2 }],
});

/** Answers with what each file is said to measure; a file it was not told about does not render. */
function engine(measures: Readonly<Record<string, ColorMeasurement>>): {
  readonly acquire: TemporalEvidenceAcquirer;
  readonly rendered: string[];
} {
  const rendered: string[] = [];
  const acquire: TemporalEvidenceAcquirer = async (sent, requests) => ({
    renderSettings: SETTINGS,
    results: requests.flatMap((request) => {
      if (request.kind !== 'shot_color') return [];
      const clip = sent.timeline.tracks[0]!.clips.find(
        (candidate) => Math.round(candidate.start * sent.fps) === request.startFrame,
      )!;
      rendered.push(clip.assetId);
      const measured = measures[clip.assetId];
      if (measured === undefined) return [];
      const { luma, chroma, warmth, contrastIdx, neutrals = [] } = measured;
      return [
        {
          schemaVersion: 1 as const,
          requestId: request.requestId,
          projectRevision: request.projectRevision,
          renderSettings: SETTINGS,
          kind: 'shot_color' as const,
          sample: {
            lumaMean: luma.mean,
            lumaP10: luma.p10,
            lumaP90: luma.p90,
            ...chroma,
            warmth,
            contrastIdx,
            neutrals: [...neutrals],
          },
        },
      ];
    }),
  });
  return { acquire, rendered };
}

describe('the colour of the whole cut', () => {
  const cut = project([
    { id: 'one', start: 0, end: 2 },
    { id: 'two', start: 2, end: 4 },
    { id: 'cold', start: 4, end: 6 },
  ]);
  const measures = {
    one_file: facts(0),
    two_file: facts(0.2, 2),
    cold_file: facts(-1, -9, 3),
  };

  it('gives the frame of a shot with no greys, and names where neighbours sit apart', async () => {
    const table = cutColorTable(await readCutColor(cut, engine(measures).acquire));
    expect(table.split('\n').slice(1)).toEqual([
      'one 0.0–2.0s: 0; no greys (frame even)',
      'two 2.0–4.0s: +0.2; no greys (frame 2 warm)',
      'cold 4.0–6.0s: -1.0; no greys (frame 9 cool, 3 magenta)',
      'Biggest steps between neighbours: two → cold 1.2 stops darker, frame 11 cooler.',
    ]);
  });

  it('ranks neighbours on their greys, whatever their subjects do to the averages', async () => {
    const table = cutColorTable(
      await readCutColor(
        cut,
        engine({
          one_file: withGreys(facts(0, 14, -9), 0, 4),
          two_file: withGreys(facts(0, -10, 3), 1, 3),
          cold_file: withGreys(facts(0, -10, 3), -5, 0),
        }).acquire,
      ),
    );
    expect(table.split('\n').slice(1)).toEqual([
      'one 0.0–2.0s: 0; mids 4 magenta',
      'two 2.0–4.0s: 0; mids 1 warm, 3 magenta',
      'cold 4.0–6.0s: 0; mids 5 cool',
      'Biggest steps between neighbours: two → cold greys 6 cooler, 3 greener.',
    ]);
  });

  it('says so when no neighbours sit apart, and names a shot nothing could render', async () => {
    const reading = await readCutColor(
      cut,
      engine({ one_file: facts(0), two_file: facts(0.1) }).acquire,
    );
    const table = cutColorTable(reading);
    expect(table).toContain('No neighbours sit a third of a stop');
    expect(table).toContain('Could not be rendered, so not measured: cold.');
  });

  it('reads what the viewer sees: a cutaway between two halves of a take, nothing buried', async () => {
    const layered = project(
      [{ id: 'cutaway', start: 2, end: 4 }],
      [{ id: 'take', start: 0, end: 6 }],
      [{ id: 'buried', start: 1, end: 5 }],
    );
    const { acquire, rendered } = engine({ cutaway_file: facts(1), take_file: facts(0) });
    const reading = await readCutColor(layered, acquire);
    expect(rendered).toEqual(['take_file', 'cutaway_file']);
    expect(reading.shots.map(({ clipId, start, end }) => [clipId, start, end])).toEqual([
      ['take', 0, 6],
      ['cutaway', 2, 4],
    ]);
    expect(reading.neighbours).toEqual([
      { from: 'take', to: 'cutaway' },
      { from: 'cutaway', to: 'take' },
    ]);
  });
});

describe('a reading of the cut the run already holds', () => {
  const cut = project([
    { id: 'one', start: 0, end: 2 },
    { id: 'two', start: 2, end: 4 },
  ]);
  const measures = {
    one_file: withGreys(facts(0), 0, 0),
    two_file: withGreys(facts(1), 0, 0),
  };
  const args = { targetClipIds: ['two'], referenceClipId: 'one' };

  const contextWith = async (evidence: EvidenceStore): Promise<ToolContext> => {
    evidence.put({
      key: 'measure_color:{}',
      source: 'measure_color',
      descriptor: 'Measuring the colour of the cut',
      data: await readCutColor(cut, engine(measures).acquire),
    });
    return { project: cut, evidence };
  };

  it('is what a match solves from, with nothing rendered again', async () => {
    const { acquire, rendered } = engine(measures);
    const ctx = await contextWith(new EvidenceStore());
    const read = await readColorOnScreen('match_color', ctx, args, acquire);
    expect(rendered).toEqual([]);
    expect(read.colorOnScreen?.get('two')?.measurement).toEqual(measures.two_file);
  });

  it('is retired by a grade, so the shots are measured as they look after it', async () => {
    const { acquire, rendered } = engine(measures);
    const evidence = new EvidenceStore();
    const ctx = await contextWith(evidence);
    evidence.invalidate(['apply_color_grade'], 'apply_look');
    await readColorOnScreen('match_color', ctx, args, acquire);
    expect(rendered).toEqual(['one_file', 'two_file']);
  });
});
