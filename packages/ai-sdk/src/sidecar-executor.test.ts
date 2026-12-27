/**
 * Tests for the sidecar-backed {@link HostToolExecutor} (Phase T3): route/body
 * translation, honest failure on non-2xx / timeout / unsupported tools, and
 * Stop-signal cancellation. `fetch` is injected — fully offline.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Project } from '@framepilot/timeline-schema';
import {
  analysisBody,
  canUseUnifiedRoute,
  createSidecarExecutor,
  describeFootageBody,
  describeTransportFailure,
  engineErrorDetail,
  footageMapBody,
  frameBody,
  interpretIndexLoop,
  projectOrientation,
  searchBody,
  summarizeAnalysis,
  unifiedAnalysisBody,
  unwrapDescribeFootage,
  unwrapFootageMap,
  unwrapFrame,
  unwrapSearch,
  unwrapSessionContext,
  unwrapUnifiedAnalysis,
  unwrapVisualSearch,
  visualReasonGuidance,
  visualSearchBody,
  withEmptyAnalysisReading,
} from './sidecar-executor.js';
import type { VisualIndexLoopResult } from './visual-index-client.js';
import { outcomeFromExecutorError } from './tool-executor.js';
import { createAnalysisBudget } from './kernel/cost/analysis-caps.js';
import type { ToolCall } from './providers/types.js';
import { makeProject } from './__fixtures__/project.js';

const project: Project = makeProject();
const ctx = { project };
const call = (name: string, args: Record<string, unknown> = {}): ToolCall => ({
  id: 'c1',
  name,
  arguments: args,
});

/** A fetch stub that records the request and replies with the given response. */
function fetchStub(
  reply: { ok: boolean; status?: number; json?: unknown; text?: string },
  onRequest?: (url: string, init: RequestInit) => void,
): typeof fetch {
  return (async (url: string | URL | Request, init?: RequestInit) => {
    onRequest?.(String(url), init ?? {});
    return {
      ok: reply.ok,
      status: reply.status ?? (reply.ok ? 200 : 500),
      json: async () => reply.json,
      text: async () => reply.text ?? '',
    } as Response;
  }) as typeof fetch;
}

describe('analysisBody', () => {
  it('translates camelCase args to snake_case per tool and inlines the project', () => {
    expect(
      analysisBody('analyze_silence', project, {
        assetId: 'a1',
        noiseFloorDb: -35,
        minSilenceSeconds: 0.4,
      }),
    ).toEqual({ project, asset_id: 'a1', noise_floor_db: -35, min_silence_seconds: 0.4 });
    expect(analysisBody('detect_scenes', project, { threshold: 0.3 })).toEqual({
      project,
      threshold: 0.3,
    });
    // The stretch asked for is read out of the whole track's map, so the engine never sees it.
    expect(analysisBody('detect_beats', project, { assetId: 'm', start: 4 })).toEqual({
      project,
      asset_id: 'm',
    });
    // Absent optionals are dropped so the engine applies its own defaults.
    expect(analysisBody('analyze_silence', project, {})).toEqual({ project });
  });
});

describe('unifiedAnalysisBody', () => {
  it('builds the /analyze body with the mapped kind and the project id for brain persistence', () => {
    expect(unifiedAnalysisBody('detect_beats', project, { assetId: 'a1' })).toEqual({
      project,
      assetId: 'a1',
      kinds: ['beats'],
      projectId: project.id,
    });
  });
});

describe('summarizeAnalysis', () => {
  it('summarizes each analysis result shape, with a generic fallback', () => {
    expect(summarizeAnalysis('analyze_silence', { ranges: [1, 2] })).toBe('Found 2 silent ranges');
    expect(summarizeAnalysis('analyze_silence', { ranges: [1] })).toBe('Found 1 silent range');
    expect(summarizeAnalysis('detect_scenes', { cuts: [1] })).toBe('Found 1 scene cut');
    expect(
      summarizeAnalysis('detect_beats', { beats: [1, 2, 3], tempoBpm: 120.4, sections: [1, 2] }),
    ).toBe('Steady beat · 120 BPM · 2 sections');
    expect(summarizeAnalysis('detect_beats', { beats: [], tempoBpm: null, sections: [1] })).toBe(
      'No steady beat · 1 section',
    );
    expect(summarizeAnalysis('detect_beats', null)).toBe('Analysis complete');
  });

  it('reads an empty silence result as "none that long", not as "none at all"', () => {
    // `ranges` is filtered inside ffmpeg, so it is empty by construction whenever the
    // threshold overshoots. "Found 0 silent ranges" over a measured 56 is the confident
    // negative that made a whole run abandon dead-air removal.
    expect(
      summarizeAnalysis('analyze_silence', {
        ranges: [],
        measuredCount: 56,
        longestSeconds: 0.449,
      }),
    ).toBe('No gap that long — 56 shorter silence(s) measured, longest 0.449s');
    // Nothing measured at all is still an honest zero.
    expect(summarizeAnalysis('analyze_silence', { ranges: [], measuredCount: 0 })).toBe(
      'Found 0 silent ranges',
    );
  });

  it('reads an empty scene-cut result as a continuous take, not as a finding', () => {
    // The captured run filed "Found 0 scene cuts" as an established footage fact and then
    // picked 30 seconds out of 575 with no content evidence at all.
    expect(summarizeAnalysis('detect_scenes', { cuts: [] })).toBe(
      'No hard cuts in this footage — it is one continuous take',
    );
    const annotated = withEmptyAnalysisReading('detect_scenes', {
      assetId: 'asset_1',
      cuts: [],
    });
    expect(annotated.interpretation).toContain('one continuous take');
    expect(annotated.interpretation).toContain('map_footage');
    // A real result is never annotated — the cuts ARE the answer.
    expect(
      withEmptyAnalysisReading('detect_scenes', { assetId: 'asset_1', cuts: [1.5] }),
    ).not.toHaveProperty('interpretation');
    expect(withEmptyAnalysisReading('detect_beats', { beats: [] })).not.toHaveProperty(
      'interpretation',
    );
  });

  it('reports why a beat result is empty instead of "No steady beat"', () => {
    // "No steady beat" reads as a detector that listened and heard nothing; the engine's
    // reason says the media never had audio to listen to, which is what the caller acts on.
    expect(
      summarizeAnalysis('detect_beats', {
        beats: [],
        tempoBpm: null,
        reason: 'clip.mp4 has no audio track, so there are no beats to detect.',
      }),
    ).toBe('clip.mp4 has no audio track, so there are no beats to detect.');
  });

  it('reports why a silence result is empty instead of "Found 0 silent ranges"', () => {
    // Mirrors the detect_beats reason case: "Found 0 silent ranges" reads as a detector
    // that ran over real audio; the engine's reason says the media had no audio at all.
    expect(
      summarizeAnalysis('analyze_silence', {
        ranges: [],
        reason: 'clip.mp4 has no audio track, so there is no silence to detect.',
      }),
    ).toBe('clip.mp4 has no audio track, so there is no silence to detect.');
    // A reason alongside real ranges is not a degrade — the ranges are the answer.
    expect(summarizeAnalysis('analyze_silence', { ranges: [1], reason: 'x' })).toBe(
      'Found 1 silent range',
    );
  });

  it('pluralizes/singularizes each shape correctly', () => {
    expect(summarizeAnalysis('detect_scenes', { cuts: [1, 2] })).toBe('Found 2 scene cuts');
  });

  it('summarizes a transcribe result, singular and plural', () => {
    expect(summarizeAnalysis('transcribe', { words: [1, 2, 3] })).toBe('Transcribed 3 timed words');
    expect(summarizeAnalysis('transcribe', { words: [1] })).toBe('Transcribed 1 timed word');
  });
});

describe('engineErrorDetail', () => {
  it('unwraps the FastAPI detail sentence and passes anything else through verbatim', () => {
    expect(engineErrorDetail('{"detail":"clip.mp4 could not be decoded."}')).toBe(
      'clip.mp4 could not be decoded.',
    );
    // Not the engine's error shape → never swallowed, never emptied.
    expect(engineErrorDetail('<html>502 Bad Gateway</html>')).toBe('<html>502 Bad Gateway</html>');
    expect(engineErrorDetail('{"detail":{"loc":["body"]}}')).toBe('{"detail":{"loc":["body"]}}');
    expect(engineErrorDetail('{"detail":""}')).toBe('{"detail":""}');
    expect(engineErrorDetail('')).toBe('');
  });

  it('reduces a FastAPI validation error to loc+msg and never echoes the rejected input', () => {
    // The real regression: `input` is the whole rejected request body — the inlined project
    // with every asset's waveform `peaks`. It was flooding the model's context and the tool
    // card with kilobytes of numbers describing a one-line mistake.
    const peaks = Array.from({ length: 2000 }, (_, i) => i / 2000);
    const body = JSON.stringify({
      detail: [
        {
          type: 'missing',
          loc: ['body', 'assetId'],
          msg: 'Field required',
          input: { project: { assets: [{ id: 'a1', media: { peaks } }] } },
        },
      ],
    });
    const detail = engineErrorDetail(body);
    expect(detail).toBe('assetId: Field required');
    expect(detail).not.toContain('peaks');
  });

  it('still reads a validation entry that is missing loc or msg', () => {
    // Defensive: pydantic always sends both, but a proxy or a future version might not,
    // and a malformed error must still say something rather than crash the settle path.
    expect(engineErrorDetail(JSON.stringify({ detail: [{ msg: 'Field required' }] }))).toBe(
      'Field required',
    );
    expect(engineErrorDetail(JSON.stringify({ detail: [{ loc: ['body', 'k'] }] }))).toBe(
      'k: invalid',
    );
  });

  it('caps any error body, so no engine response can flood the run', () => {
    const detail = engineErrorDetail(JSON.stringify({ detail: 'x'.repeat(5000) }));
    expect(detail.length).toBeLessThan(500);
    expect(detail).toMatch(/truncated/);
    // A non-JSON wall of text is bounded on the same rule.
    expect(engineErrorDetail('y'.repeat(5000)).length).toBeLessThan(500);
  });
});

describe('canUseUnifiedRoute', () => {
  it('requires a mapped tool, an explicit assetId, and no custom tuning params', () => {
    expect(canUseUnifiedRoute('analyze_silence', { assetId: 'a1' })).toBe(true);
    expect(canUseUnifiedRoute('detect_scenes', { assetId: 'a1' })).toBe(true);
    expect(canUseUnifiedRoute('detect_beats', { assetId: 'a1' })).toBe(true);
    // Id-less calls keep the legacy routes' default-asset semantics
    // (detect-scenes picks the first VIDEO asset; /analyze the first a/v asset).
    expect(canUseUnifiedRoute('analyze_silence', {})).toBe(false);
    // Custom tuning params cannot ride the unified route (it runs engine defaults).
    expect(canUseUnifiedRoute('analyze_silence', { assetId: 'a1', noiseFloorDb: -35 })).toBe(false);
    expect(canUseUnifiedRoute('detect_scenes', { assetId: 'a1', threshold: 0.3 })).toBe(false);
    expect(canUseUnifiedRoute('detect_beats', { assetId: 'a1', start: 4, end: 8 })).toBe(true);
    expect(canUseUnifiedRoute('render_preview', { assetId: 'a1' })).toBe(false);
  });
});

describe('unwrapUnifiedAnalysis', () => {
  it('re-wraps an ok entry into the legacy payload shape, noting brain cache hits', () => {
    const response = {
      assetId: 'a1',
      depth: 'standard',
      results: [{ kind: 'silence', status: 'ok', cached: true, result: { ranges: [{}] } }],
    };
    expect(unwrapUnifiedAnalysis('analyze_silence', response)).toEqual({
      status: 'completed',
      summary: 'Found 1 silent range (from project brain)',
      data: { assetId: 'a1', ranges: [{}] },
    });
  });

  it('settles a non-ok entry to an honest failure with the engine reason', () => {
    const response = {
      assetId: 'a1',
      results: [{ kind: 'scenes', status: 'skipped', reason: 'Asset has no video timeline.' }],
    };
    const outcome = unwrapUnifiedAnalysis('detect_scenes', response);
    expect(outcome.status).toBe('failed');
    expect(outcome.summary).toMatch(/Asset has no video timeline/);
  });

  it('settles an unavailable entry to a warning so one un-analysable asset cannot end the run', () => {
    const outcome = unwrapUnifiedAnalysis('detect_beats', {
      assetId: 'a1',
      results: [
        {
          kind: 'beats',
          status: 'unavailable',
          reason: 'clip.mp4 has no audio track, so there are no beats to detect.',
        },
      ],
    });
    // `warning` is not terminal in the graph executor; `failed` is.
    expect(outcome.status).toBe('warning');
    expect(outcome.summary).toMatch(/has no audio track/);
    // No payload: an empty analysis must never reach the semantic index as a real one.
    expect(outcome.data).toBeUndefined();
  });

  it('fails on a status-less or result-less entry without a reason string', () => {
    const outcome = unwrapUnifiedAnalysis('detect_beats', {
      assetId: 'a1',
      results: [{ kind: 'beats', status: 'failed', reason: 42 }],
    });
    expect(outcome).toMatchObject({
      status: 'failed',
      summary: expect.stringMatching(/analyzer failed/) as string,
    });
  });

  it('never fabricates a success from a malformed response', () => {
    expect(unwrapUnifiedAnalysis('detect_beats', null).status).toBe('failed');
    expect(unwrapUnifiedAnalysis('detect_beats', { results: [] }).status).toBe('failed');
    expect(
      unwrapUnifiedAnalysis('detect_beats', { assetId: 'a1', results: [{ kind: 'scenes' }] })
        .status,
    ).toBe('failed');
  });
});

describe('searchBody', () => {
  it('inlines the live project + its id and forwards query/limit', () => {
    expect(searchBody(project, { query: 'budget', limit: 5 })).toEqual({
      projectId: project.id,
      project,
      query: 'budget',
      limit: 5,
    });
    // Absent limit is dropped so the engine applies its default.
    expect(searchBody(project, { query: 'x' })).toEqual({
      projectId: project.id,
      project,
      query: 'x',
    });
  });
});

describe('unwrapSearch', () => {
  it('completes with hits, enriching asset hits with clip placements', () => {
    const outcome = unwrapSearch('search_media', project, {
      available: true,
      hits: [
        { type: 'transcript', start: 5, end: 5.9, snippet: '[budget]', score: 1.2 },
        { type: 'asset', assetId: 'asset_1', snippet: 'media/a.mp4', score: 0 },
      ],
    });
    expect(outcome.status).toBe('completed');
    expect(outcome.summary).toBe('Found 2 matches');
    const hits = (outcome.data as { hits: Record<string, unknown>[] }).hits;
    // Transcript hits pass through untouched (already timeline seconds).
    expect(hits[0]).toEqual({
      type: 'transcript',
      start: 5,
      end: 5.9,
      snippet: '[budget]',
      score: 1.2,
    });
    // The asset hit gains the timeline placements of every clip using it.
    expect(hits[1]?.placements).toEqual([
      { clipId: 'clip_a', start: 0, end: 6 },
      { clipId: 'clip_b', start: 6, end: 10 },
    ]);
  });

  it('gives a transcript hit its asset placements, because transcript times are asset time', () => {
    const outcome = unwrapSearch('search_media', project, {
      available: true,
      hits: [
        { type: 'transcript', assetId: 'asset_1', start: 2, end: 3, snippet: 'hook', score: 1 },
      ],
    });
    const [hit] = (outcome.data as { hits: Array<Record<string, unknown>> }).hits;
    expect(hit?.placements).toEqual(
      project.timeline.tracks
        .flatMap((track) => track.clips)
        .filter((clip) => clip.assetId === 'asset_1')
        .map((clip) => ({ clipId: clip.id, start: clip.start, end: clip.end })),
    );
  });

  it('surfaces the degraded-FTS reason in the summary and singularizes', () => {
    const outcome = unwrapSearch('search_media', project, {
      available: true,
      reason: 'FTS5 missing',
      hits: [{ type: 'marker', markerId: 'm1', start: 2, end: 2, snippet: 'hook', score: 0.4 }],
    });
    expect(outcome.summary).toBe('Found 1 match (FTS5 missing)');
  });

  it('reports the blended semantic+keyword ranking for find_similar (B3.3)', () => {
    const outcome = unwrapSearch('find_similar', project, {
      available: true,
      mode: 'blended',
      hits: [{ type: 'transcript', start: 1, end: 2, snippet: '[hook]', score: 0.8 }],
    });
    expect(outcome.summary).toBe('Found 1 match (semantic + keyword ranking)');
  });

  it('reports the keyword-only degrade reason for find_similar (B3.3)', () => {
    const outcome = unwrapSearch('find_similar', project, {
      available: true,
      mode: 'keyword',
      reason: 'no embeddings model configured',
      hits: [],
    });
    expect(outcome.summary).toBe('Found 0 matches (no embeddings model configured)');
  });

  it('settles unavailable and malformed responses to honest failures', () => {
    const unavailable = unwrapSearch('search_media', project, {
      available: false,
      reason: 'no sandbox root',
    });
    expect(unavailable.status).toBe('failed');
    expect(unavailable.summary).toContain('no sandbox root');
    const malformed = unwrapSearch('search_media', project, 'not an object');
    expect(malformed.status).toBe('failed');
    // An unreadable answer says WHAT broke and what to do with the rest of the run — the
    // model cannot tell a broken engine from a bad argument otherwise, and its only move is
    // to send the identical call again (goal.md Workstream C).
    expect(malformed.summary).toContain('no result list');
    expect(malformed.summary).toContain('not about your arguments');
    expect(malformed.summary).toContain('tell the editor');
    // `data` itself absent (null/undefined), not just a non-object value.
    expect(unwrapSearch('search_media', project, null).status).toBe('failed');
  });

  it('defaults absent hits to none and ignores a malformed hit entry', () => {
    const noHits = unwrapSearch('search_media', project, { available: true });
    expect(noHits.summary).toBe('Found 0 matches');
    const nullHit = unwrapSearch('search_media', project, { available: true, hits: [null] });
    expect((nullHit.data as { hits: unknown[] }).hits).toEqual([{}]);
  });
});

describe('visual grounding (MI6.1)', () => {
  const packet = (assetId: string, t0: number, t1: number, caption: string): unknown => ({
    assetId,
    t0,
    t1,
    sceneId: Math.round(t0),
    score: 1 / (t0 + 1),
    caption,
    transcriptOverlap: '',
    sources: ['visual'],
  });

  describe('visualSearchBody', () => {
    it('forwards the live project + query and the optional filters (MI5.1)', () => {
      expect(
        visualSearchBody(project, {
          query: 'the whiteboard',
          k: 5,
          assetIds: ['a1'],
          timeRange: [2, 8],
        }),
      ).toEqual({
        projectId: project.id,
        project,
        query: 'the whiteboard',
        k: 5,
        assetIds: ['a1'],
        timeRange: [2, 8],
      });
    });

    it('omits absent optionals and sends no keys when the host holds none', () => {
      const body = visualSearchBody(project, { query: 'x' });
      expect(body).toEqual({ projectId: project.id, project, query: 'x' });
      expect(body).not.toHaveProperty('nvidiaKeys');
      expect(body).not.toHaveProperty('twelveLabsKey');
    });

    it('forwards the host-held embedding keys so search reaches the indexed backend', () => {
      const body = visualSearchBody(
        project,
        { query: 'x' },
        { twelveLabsKey: 'tl-secret', nvidiaKeys: 'nv-secret' },
      );
      expect(body.twelveLabsKey).toBe('tl-secret');
      expect(body.nvidiaKeys).toBe('nv-secret');
    });

    it('drops empty-string keys rather than shadowing the engine env fallback', () => {
      const body = visualSearchBody(project, { query: 'x' }, { twelveLabsKey: '', nvidiaKeys: '' });
      expect(body).not.toHaveProperty('twelveLabsKey');
      expect(body).not.toHaveProperty('nvidiaKeys');
    });

    it('forwards the local visual-embed pack handle so a pack-indexed brain is searchable', () => {
      const handle = '{"packId":"framepilot.visual-embed"}';
      const body = visualSearchBody(project, { query: 'x' }, { visualEmbedPack: handle });
      expect(body.visualEmbedPack).toBe(handle);
      expect(visualSearchBody(project, { query: 'x' }, {})).not.toHaveProperty('visualEmbedPack');
    });
  });

  describe('describeFootageBody', () => {
    it('builds a keyless deterministic enumeration request for one asset (§3.5)', () => {
      const body = describeFootageBody(project, { assetId: 'a1', timeRange: [0, 4] });
      expect(body).toEqual({
        projectId: project.id,
        project,
        assetId: 'a1',
        timeRange: [0, 4],
      });
      expect(body).not.toHaveProperty('query');
    });

    it('forwards twelveLabsKey so the engine recognises the TwelveLabs backend', () => {
      const body = describeFootageBody(project, { assetId: 'a1' }, { twelveLabsKey: 'tl-secret' });
      expect(body.twelveLabsKey).toBe('tl-secret');
    });
  });

  describe('footageMapBody', () => {
    it('builds a minimal body from just the project (assetId/refresh/key all optional)', () => {
      const body = footageMapBody(project, {});
      expect(body).toEqual({ projectId: project.id, project });
    });

    it('forwards assetId, a true refresh, and a twelveLabsKey when supplied', () => {
      const body = footageMapBody(
        project,
        { assetId: 'a1', refresh: true },
        { twelveLabsKey: 'tl-secret' },
      );
      expect(body).toEqual({
        projectId: project.id,
        project,
        assetId: 'a1',
        refresh: true,
        twelveLabsKey: 'tl-secret',
      });
    });

    it('ignores a falsy refresh', () => {
      const body = footageMapBody(project, { refresh: false });
      expect(body).not.toHaveProperty('refresh');
    });
  });

  describe('unwrapFootageMap', () => {
    it('settles through the footage-map contract, not past it', () => {
      // Run `accd014d`. Every other reader of a footage map goes through
      // `footageMapSchema` — the context digest, the understanding panel — and that is
      // where a chapter whose summary merely repeats its title becomes one sentence. This
      // settle forwarded the wire record instead, so the MODEL was the one reader getting
      // the un-normalised map: 28,264 characters where the contract says 15,855, against a
      // 16,000-character `recall_evidence`. That gap was a second model turn, and the run
      // had two left.
      const sentence = 'A man in a brown jacket stands on a stone path below wooded hills.';
      const outcome = unwrapFootageMap({
        available: true,
        backend: 'twelvelabs',
        chapters: [
          { t0: 0, t1: 0, title: sentence, summary: sentence, assetId: 'asset_1' },
          { t0: 0, t1: 0, title: 'Second', summary: sentence, assetId: 'asset_2' },
        ],
        highlights: [],
      });
      const { chapters } = outcome.data as { chapters: Record<string, unknown>[] };
      // The repeat is gone and the key with it; the real description is untouched.
      expect(chapters[0]).toEqual({ t0: 0, t1: 0, title: sentence, assetId: 'asset_1' });
      expect(chapters[1]).toMatchObject({ title: 'Second', summary: sentence });
      // `similarGroup: null` says nothing and is not sent.
      expect(chapters[0]).not.toHaveProperty('similarGroup');
    });

    it('still forwards a response the contract does not recognise', () => {
      // Normalisation is an improvement on the payload, never a gate on it: an engine
      // shape this schema has not learned yet must still reach the model.
      const outcome = unwrapFootageMap({
        available: true,
        chapters: [{ t0: 'nope', t1: 10, title: 'Intro' }],
      });
      expect(outcome.status).toBe('completed');
      expect((outcome.data as { chapters: unknown[] }).chapters).toHaveLength(1);
    });

    it('hands chapters/highlights back verbatim on a mapped response', () => {
      const outcome = unwrapFootageMap({
        available: true,
        backend: 'twelvelabs',
        durationSec: 120,
        summary: 'A product demo.',
        chapters: [{ t0: 0, t1: 10, title: 'Intro', summary: '' }],
        highlights: [{ t0: 1, t1: 2, label: 'reveal', score: 0.9 }],
      });
      expect(outcome.status).toBe('completed');
      expect(outcome.summary).toContain('Mapped 1 chapter and 1 highlight');
      const data = outcome.data as { chapters: unknown[]; highlights: unknown[]; backend: string };
      expect(data.chapters).toHaveLength(1);
      expect(data.backend).toBe('twelvelabs');
    });

    it('pluralizes chapters/highlights correctly', () => {
      const outcome = unwrapFootageMap({
        available: true,
        chapters: [
          { t0: 0, t1: 10, title: 'A' },
          { t0: 10, t1: 20, title: 'B' },
        ],
        highlights: [],
      });
      expect(outcome.summary).toContain('Mapped 2 chapters and 0 highlights');
    });

    it('is an honest no-op (warning) when available with a reason and no chapters', () => {
      const outcome = unwrapFootageMap({
        available: true,
        reason: 'not_indexed',
        chapters: [],
      });
      expect(outcome.status).toBe('warning');
      // The bare token is what run `369e8c82` read six times and could not act on.
      expect(outcome.summary).not.toContain('"map_footage": not_indexed');
      expect(outcome.summary).toContain('do not call this again');
      expect((outcome.data as { reason: string }).reason).toContain('chapters or highlights');
    });

    it('speaks about mapping, not describing, and offers a map-sized substitute', () => {
      const outcome = unwrapFootageMap({
        available: true,
        reason: 'not_indexed',
        chapters: [],
      });
      // A whole-asset map is replaced by sampling ACROSS the asset — one frame is the
      // answer to `describe_footage`'s question, not to this one.
      expect(outcome.summary).toContain('chapters or highlights');
      expect(outcome.summary).toContain('across its duration');
      expect(outcome.summary).not.toContain('nothing to describe');
    });

    it('passes an unrecognized reason through verbatim rather than decorating it', () => {
      // `invalid_api_key` also comes back available:true with no chapters. We have no
      // evidence about it, so it must reach the model exactly as the engine said it.
      const outcome = unwrapFootageMap({
        available: true,
        reason: 'invalid_api_key',
        chapters: [],
      });
      expect(outcome.status).toBe('warning');
      expect(outcome.summary).toBe('"map_footage": invalid_api_key');
      expect((outcome.data as { reason: string }).reason).toBe('invalid_api_key');
    });

    it('expands pegasus_unavailable into a run-wide stop, not a per-clip one', () => {
      const outcome = unwrapFootageMap({
        available: true,
        reason: 'pegasus_unavailable',
        chapters: [],
      });
      expect(outcome.summary).toContain('no clip can be mapped in this run');
      expect(outcome.summary).toContain('could not map the footage');
    });

    it('warns with a route the model can actually take on an empty map', () => {
      const outcome = unwrapFootageMap({ available: true, chapters: [] });
      expect(outcome.status).toBe('warning');
      // Never `index_media`: it is implicit lifecycle work and is withheld from every
      // model-facing scope, so naming it points at a capability the model has not got.
      expect(outcome.summary).not.toContain('index_media');
      expect(outcome.summary).toContain('automatically in the background');
      expect(outcome.summary).toContain('get_frame');
    });

    it('reads a map still being generated as on its way, naming the footage', () => {
      // The 58:51 reel: Pegasus reads the whole video before answering, so the engine
      // waits a bounded time and says which assets are still mapping. `not_indexed`
      // guidance here would tell the model to give up on footage minutes from a map.
      const outcome = unwrapFootageMap({
        available: true,
        backend: 'twelvelabs',
        reason: 'mapping',
        pendingAssets: ['asset_moon'],
        chapters: [],
      });
      expect(outcome.status).toBe('warning');
      expect(outcome.summary).toContain('still being generated for asset_moon');
      expect(outcome.summary).toContain('Call map_footage again in a minute');
      expect(outcome.summary).toContain('every other tool works meanwhile');
      expect(outcome.summary).not.toContain('do not call this again');
      expect((outcome.data as { pendingAssets: string[] }).pendingAssets).toEqual(['asset_moon']);
    });

    it('serves a partial map and says which footage is still mapping', () => {
      const outcome = unwrapFootageMap({
        available: true,
        backend: 'twelvelabs',
        pendingAssets: ['asset_moon'],
        chapters: [{ t0: 0, t1: 30, title: 'Taxi', assetId: 'asset_x59' }],
        highlights: [],
      });
      expect(outcome.status).toBe('completed');
      expect(outcome.summary).toContain('Mapped 1 chapter and 0 highlights');
      expect(outcome.summary).toContain('still being generated for asset_moon');
      expect((outcome.data as { pendingAssets: string[] }).pendingAssets).toEqual(['asset_moon']);
    });

    it('expands the bare mapping reason into an instruction when no asset is named', () => {
      const outcome = unwrapFootageMap({ available: true, reason: 'mapping', chapters: [] });
      expect(outcome.status).toBe('warning');
      expect(outcome.summary).toContain('still being generated');
      expect(outcome.summary).toContain('Call map_footage again in a minute');
    });

    it('treats missing chapters/highlights keys as empty, not a crash', () => {
      const outcome = unwrapFootageMap({ available: true });
      expect(outcome.status).toBe('warning');
    });

    it('fails honestly when the brain is unavailable', () => {
      const outcome = unwrapFootageMap({ available: false, reason: 'projects_root is not set' });
      expect(outcome.status).toBe('failed');
      expect(outcome.summary).toContain('projects_root is not set');
    });

    it('fails on a malformed payload with a reason the model can act on', () => {
      const outcome = unwrapFootageMap(null);
      expect(outcome.status).toBe('failed');
      expect(outcome.summary).toContain('no chapters and no reason');
      expect(outcome.summary).toContain('not about your arguments');
      expect(outcome.summary).toContain('tell the editor');
    });
  });

  describe('unwrapVisualSearch', () => {
    it('hands packets back verbatim on an available response with hits', () => {
      const outcome = unwrapVisualSearch('search_visual', {
        available: true,
        backend: 'sqlite-vec',
        packets: [packet('a1', 1, 3, 'a whiteboard'), packet('a1', 5, 7, 'a laptop')],
      });
      expect(outcome.status).toBe('completed');
      expect(outcome.summary).toContain('2 visual evidence packets');
      const data = outcome.data as { packets: unknown[]; backend: string };
      expect(data.packets).toHaveLength(2);
      expect(data.backend).toBe('sqlite-vec');
    });

    it('is an honest no-op (warning) when available with a reason and no packets', () => {
      const outcome = unwrapVisualSearch('search_visual', {
        available: true,
        reason: 'all_keys_failing',
        packets: [],
      });
      expect(outcome.status).toBe('warning');
      expect(outcome.summary).toContain('all_keys_failing');
      expect((outcome.data as { reason: string }).reason).toBe('all_keys_failing');
    });

    it('warns with a route the model can actually take on an empty search', () => {
      const outcome = unwrapVisualSearch('search_visual', { available: true, packets: [] });
      expect(outcome.status).toBe('warning');
      expect(outcome.summary).not.toContain('index_media');
      expect(outcome.summary).toContain('may not be indexed yet');
      expect(outcome.summary).toContain('get_frame');
    });

    it('fails honestly when the brain is unavailable, never fabricating packets', () => {
      const outcome = unwrapVisualSearch('search_visual', {
        available: false,
        reason: 'projects_root is not set',
      });
      expect(outcome.status).toBe('failed');
      expect(outcome.summary).toContain('projects_root is not set');
    });

    it('fails on a malformed payload', () => {
      expect(unwrapVisualSearch('search_visual', null).status).toBe('failed');
      expect(unwrapVisualSearch('search_visual', 'nope').status).toBe('failed');
    });

    it('treats a missing packets key on an available response as empty, not a crash', () => {
      const outcome = unwrapVisualSearch('search_visual', { available: true });
      expect(outcome.status).toBe('warning');
    });

    it('pluralizes "1 visual evidence packet" for a single hit', () => {
      const outcome = unwrapVisualSearch('search_visual', {
        available: true,
        packets: [packet('a1', 1, 3, 'a whiteboard')],
      });
      expect(outcome.summary).toContain('1 visual evidence packet');
      expect(outcome.summary).not.toContain('1 visual evidence packets');
    });
  });

  describe('unwrapDescribeFootage', () => {
    it('re-sorts packets into a start→end walk of the footage', () => {
      const outcome = unwrapDescribeFootage({
        available: true,
        backend: 'brute-force',
        packets: [packet('a1', 5, 7, 'later'), packet('a1', 1, 3, 'earlier')],
      });
      expect(outcome.status).toBe('completed');
      expect(outcome.summary).toContain('2 scenes');
      const t0s = (outcome.data as { packets: { t0: number }[] }).packets.map((p) => p.t0);
      expect(t0s).toEqual([1, 5]);
    });

    it('sorts a packet with a non-numeric t0 last', () => {
      const outcome = unwrapDescribeFootage({
        available: true,
        packets: [{ assetId: 'a1', caption: 'no time' }, packet('a1', 1, 3, 'earlier')],
      });
      const t0s = (outcome.data as { packets: { t0: unknown }[] }).packets.map((p) => p.t0);
      expect(t0s[0]).toBe(1);
    });

    it('pluralizes "1 scene" for a single packet', () => {
      const outcome = unwrapDescribeFootage({
        available: true,
        packets: [packet('a1', 1, 3, 'only one')],
      });
      expect(outcome.summary).toContain('Described 1 scene in order');
    });

    it('reads a description still being generated as on its way, not absent', () => {
      const outcome = unwrapDescribeFootage({
        available: true,
        backend: 'twelvelabs',
        reason: 'mapping',
        packets: [],
      });
      expect(outcome.status).toBe('warning');
      expect(outcome.summary).toContain('still being generated');
      expect(outcome.summary).toContain('Call describe_footage again in a minute');
      expect(outcome.summary).not.toContain('do not call this again');
    });

    it('passes a failure / honest no-op through unchanged', () => {
      expect(unwrapDescribeFootage({ available: false, reason: 'no brain' }).status).toBe('failed');
      expect(unwrapDescribeFootage({ available: true, packets: [] }).status).toBe('warning');
    });
  });

  describe('interpretIndexLoop', () => {
    const result = (over: Partial<VisualIndexLoopResult>): VisualIndexLoopResult => ({
      status: 'done',
      ...over,
    });

    it('reports completion with the span/asset counts', () => {
      const outcome = interpretIndexLoop(
        result({ status: 'done', last: { available: true, indexed: 12, total: 3 } as never }),
        true,
      );
      expect(outcome.status).toBe('completed');
      expect(outcome.summary).toContain('search_visual now');
    });

    it('pluralizes "1 span" and "1 asset" for a single-item result', () => {
      const outcome = interpretIndexLoop(
        result({ status: 'done', last: { available: true, indexed: 1, total: 1 } as never }),
        true,
      );
      expect(outcome.summary).toContain('1 span across 1 asset.');
    });

    it('warns, instead of inviting a search, when only the keyless measured tier ran', () => {
      // Measured live: with no embeddings key and no local pack the job finishes with
      // indexed 0 and `labelled: skipped: no_api_key`, and the next search_visual,
      // describe_footage and map_footage all refuse. "You can search_visual now" sent the
      // model straight into those three refusals.
      const outcome = interpretIndexLoop(
        result({
          status: 'done',
          last: {
            available: true,
            indexed: 0,
            total: 2,
            tiers: { measured: 'ok', labelled: 'skipped: no_api_key', described: 'skipped' },
            coverage: { measured: 2, labelled: 0, described: 0, total: 2 },
          } as never,
        }),
        true,
      );
      expect(outcome.status).toBe('warning');
      expect(outcome.summary).not.toContain('search_visual now');
      expect(outcome.summary).toContain('no_api_key');
    });

    it('still reports completion when a local pack labelled the footage', () => {
      const outcome = interpretIndexLoop(
        result({
          status: 'done',
          last: {
            available: true,
            indexed: 0,
            total: 2,
            tiers: { measured: 'ok', labelled: 'ok', described: 'ok' },
            coverage: { measured: 2, labelled: 2, described: 2, total: 2 },
          } as never,
        }),
        true,
      );
      expect(outcome.status).toBe('completed');
    });

    it('warns honestly when there is no media to index, and does NOT blame a key', () => {
      // It used to say "no embedding key is configured, so the footage cannot be
      // indexed". Measurement needs no key (ADR 0175), so that sentence would now send
      // the model to tell the editor to fix a setting that is not the problem.
      const outcome = interpretIndexLoop(result({ status: 'nothing-to-index' }), true);
      expect(outcome.status).toBe('warning');
      expect(outcome.summary).toContain('no media in this project');
      expect(outcome.summary).not.toContain('key');
    });

    it('fails when the engine is unavailable or unreachable', () => {
      expect(interpretIndexLoop(result({ status: 'unavailable' }), true).status).toBe('failed');
      expect(interpretIndexLoop(result({ status: 'unreachable' }), true).status).toBe('failed');
    });

    it('falls back to a generic reason when unavailable with none given', () => {
      const outcome = interpretIndexLoop(result({ status: 'unavailable' }), true);
      expect(outcome.summary).toContain('visual indexing is unavailable on this build');
    });

    it("surfaces the engine's own reason when unavailable with one given", () => {
      const outcome = interpretIndexLoop(
        result({ status: 'unavailable', last: { reason: 'no sandbox root configured' } as never }),
        true,
      );
      expect(outcome.summary).toContain('no sandbox root configured');
    });

    it('reports cancellation and resumable key-failure', () => {
      expect(interpretIndexLoop(result({ status: 'cancelled' }), true).status).toBe('cancelled');
      const failing = interpretIndexLoop(
        result({ status: 'keys-failing', last: { cursor: 1, total: 4 } as never }),
        true,
      );
      expect(failing.status).toBe('warning');
      expect(failing.summary).toContain('resumable');
    });

    const GONE = 'the embeddings service answered HTTP 410 (gone)';

    it('does not ask for a key when the embeddings service is what is missing', () => {
      const outcome = interpretIndexLoop(
        result({
          status: 'done',
          last: {
            indexed: 0,
            total: 3,
            tiers: { measured: 'ok', labelled: `skipped: ${GONE}`, described: 'ok' },
          } as never,
        }),
        true,
      );
      expect(outcome.status).toBe('warning');
      expect(outcome.summary).toContain('embeddings service is no longer available');
      expect(outcome.summary).toContain('not a problem with the keys');
      expect(outcome.summary).not.toContain('needs an embeddings key');
    });

    it('blames the keys only for a key failure', () => {
      const gone = interpretIndexLoop(
        result({ status: 'embeddings-unavailable', last: { reason: GONE } as never }),
        true,
      );
      expect(gone.status).toBe('warning');
      expect(gone.summary).toContain('not a problem with the keys');
      const stopped = interpretIndexLoop(
        result({
          status: 'stopped',
          last: { cursor: 1, total: 4, reason: 'TwelveLabs API error (HTTP 500).' } as never,
        }),
        true,
      );
      expect(stopped.status).toBe('warning');
      expect(stopped.summary).toContain(
        'stopped at 1/4: TwelveLabs API error (HTTP 500). The rest is resumable later.',
      );
      expect(stopped.summary).not.toContain('keys');
    });

    it.each([
      [
        'the embeddings service answered HTTP 404 (this account has no access to the model)',
        "the NVIDIA account behind the embeddings key does not have access to the embeddings model FramePilot uses (access is granted to that account on NVIDIA's site)",
      ],
      [
        'the embeddings service answered HTTP 404 (not found)',
        'the embeddings service answered "not found" and the cause is not known',
      ],
    ])('names the cause without clearing the keys: %j', (reason, cause) => {
      const summaries = [
        interpretIndexLoop(
          result({
            status: 'done',
            last: { indexed: 0, total: 3, tiers: { labelled: `skipped: ${reason}` } } as never,
          }),
          true,
        ).summary,
        interpretIndexLoop(
          result({ status: 'embeddings-unavailable', last: { reason } as never }),
          true,
        ).summary,
        unwrapVisualSearch('search_visual', { available: false, reason, packets: [] }).summary,
      ];
      for (const summary of summaries) {
        expect(summary).toContain(cause);
        expect(summary).toContain('TwelveLabs key (for video)');
        expect(summary).toContain('get_frame');
        expect(summary).not.toContain('not a problem with the keys');
        expect(summary).not.toContain('no longer available');
      }
    });

    it.each(['search_visual', 'describe_footage'])('tells %s what a gone service means', (tool) => {
      for (const available of [true, false]) {
        const outcome = unwrapVisualSearch(tool, { available, reason: GONE, packets: [] });
        expect(outcome.summary).toContain('not a problem with the keys');
        expect(outcome.summary).toContain('get_frame');
      }
    });

    it('treats a single-slice (wait:false) stop as in-progress, but a waited stop as unfinished', () => {
      const kicked = interpretIndexLoop(
        result({ status: 'exhausted-slices', last: { cursor: 1, total: 4 } as never }),
        false,
      );
      expect(kicked.status).toBe('completed');
      expect(kicked.summary).toContain('background');
      const stalled = interpretIndexLoop(result({ status: 'exhausted-slices' }), true);
      expect(stalled.status).toBe('warning');
    });
  });

  describe('planSidecarCall + executor routing', () => {
    it('measures a clip through revision-bound temporal scope evidence', async () => {
      let seen: { url: string; body: Record<string, unknown> } = { url: '', body: {} };
      const samples = [0, 1, 2].flatMap((frame) =>
        ['luma', 'red', 'green', 'blue', 'saturation'].map((channel) => ({
          frame,
          channel,
          min: 0.1,
          max: 0.9,
          mean: 0.4,
          p10: 0.2,
          p50: 0.4,
          p90: 0.8,
          nearBlackRatio: 0,
          nearWhiteRatio: 0,
        })),
      );
      const executor = createSidecarExecutor({
        baseUrl: 'http://x',
        fetchFn: fetchStub(
          {
            ok: true,
            json: {
              renderSettings: {
                identity: 'temporal-evidence:1920x1080@30:captions=true',
                presetId: 'temporal-evidence',
                width: 1920,
                height: 1080,
                fps: 30,
                burnCaptions: true,
              },
              results: [
                {
                  schemaVersion: 1,
                  requestId: 'measure_color__clip_a',
                  projectRevision: project.timeline.revision ?? 0,
                  kind: 'scope',
                  samples,
                  renderSettings: {
                    identity: 'temporal-evidence:1920x1080@30:captions=true',
                    presetId: 'temporal-evidence',
                    width: 1920,
                    height: 1080,
                    fps: 30,
                    burnCaptions: true,
                  },
                },
              ],
            },
          },
          (url, init) => {
            seen = { url, body: JSON.parse(String(init.body)) as Record<string, unknown> };
          },
        ),
      });
      const outcome = await executor.run(call('measure_color', { clipId: 'clip_a' }), ctx);
      expect(seen.url).toBe('http://x/review/temporal-evidence');
      expect(seen.body).toMatchObject({
        requests: [
          {
            kind: 'scope',
            channels: [
              'luma',
              'red',
              'green',
              'blue',
              'saturation',
              'skin_red',
              'skin_green',
              'skin_blue',
            ],
          },
        ],
      });
      expect(outcome).toMatchObject({
        status: 'completed',
        data: {
          clipId: 'clip_a',
          samples,
          renderSettingsIdentity: 'temporal-evidence:1920x1080@30:captions=true',
        },
      });
    });

    it('measures every shot of the cut when no clip is named', async () => {
      const project = makeProject();
      for (const asset of project.assets) {
        if (asset.kind === 'video') asset.media = { width: 1920, height: 1080 };
      }
      const renderSettings = {
        identity: 'temporal-evidence:480x270@30:captions=false',
        presetId: 'temporal-evidence',
        width: 480,
        height: 270,
        fps: 30,
        burnCaptions: false,
      };
      const fetchFn = (async (_url: unknown, init?: RequestInit) => {
        const { requests } = JSON.parse(String(init?.body)) as {
          requests: { requestId: string; kind: string; projectRevision: number }[];
        };
        expect(requests.every(({ kind }) => kind === 'shot_color')).toBe(true);
        return new Response(
          JSON.stringify({
            renderSettings,
            results: requests.map(({ requestId, projectRevision }) => ({
              schemaVersion: 1,
              requestId,
              projectRevision,
              renderSettings,
              kind: 'shot_color',
              sample: {
                lumaMean: 0.4,
                lumaP10: 0.2,
                lumaP90: 0.7,
                uMean: 128,
                vMean: 128,
                satMean: 0.1,
                warmth: 0,
                contrastIdx: 0.5,
                skin: null,
              },
            })),
          }),
        );
      }) as unknown as typeof fetch;
      const executor = createSidecarExecutor({ baseUrl: 'http://x', fetchFn });
      const outcome = await executor.run(call('measure_color', {}), { ...ctx, project });
      const shots = project.timeline.tracks
        .filter((track) => track.type === 'video')
        .flatMap((track) => track.clips);
      expect(outcome).toMatchObject({
        status: 'completed',
        summary: `Measured the colour of ${String(shots.length)} shot${shots.length === 1 ? '' : 's'}`,
      });
      expect((outcome.data as { shots: unknown[] }).shots).toHaveLength(shots.length);
    });

    it('rejects color measurement for a missing clip before host I/O', async () => {
      let called = false;
      const executor = createSidecarExecutor({
        baseUrl: 'http://x',
        fetchFn: fetchStub({ ok: true, json: {} }, () => {
          called = true;
        }),
      });
      await expect(
        executor.run(call('measure_color', { clipId: 'missing' }), ctx),
      ).resolves.toMatchObject({
        status: 'failed',
        // The wrong-id answer names the tool that lists the right ids (commit 629b822).
        summary: expect.stringContaining('Call get_clips'),
      });
      expect(called).toBe(false);
    });

    it('routes get_frame to /render/frame with the working project and settles its image', async () => {
      let seen: { url: string; body: unknown } = { url: '', body: null };
      const executor = createSidecarExecutor({
        baseUrl: 'http://x',
        fetchFn: fetchStub(
          {
            ok: true,
            json: {
              media_type: 'image/jpeg',
              base64: 'AAECAw==',
              width: 288,
              height: 512,
              time_seconds: 2,
              duration_seconds: 60,
            },
          },
          (url, init) => {
            seen = { url, body: JSON.parse(String(init.body)) };
          },
        ),
      });
      const outcome = await executor.run(call('get_frame', { timeSeconds: 2 }), ctx);
      expect(seen.url).toBe('http://x/render/frame');
      expect(seen.body).toMatchObject({ time_seconds: 2 });
      expect(outcome.status).toBe('completed');
      expect(outcome.images).toEqual([
        {
          mediaType: 'image/jpeg',
          base64: 'AAECAw==',
          label: 'the timeline at 2.00s',
          width: 288,
          height: 512,
          timelineSeconds: [2],
        },
      ]);
    });

    it('routes search_visual to /brain/visual/search and settles its packets', async () => {
      let seen: { url: string; body: unknown } = { url: '', body: null };
      const executor = createSidecarExecutor({
        baseUrl: 'http://x',
        fetchFn: fetchStub(
          {
            ok: true,
            json: {
              available: true,
              backend: 'sqlite-vec',
              packets: [packet('a1', 1, 3, 'a shot')],
            },
          },
          (url, init) => {
            seen = { url, body: JSON.parse(String(init.body)) };
          },
        ),
      });
      const outcome = await executor.run(call('search_visual', { query: 'a shot' }), ctx);
      expect(seen.url).toBe('http://x/brain/visual/search');
      expect(seen.body).toMatchObject({ projectId: project.id, query: 'a shot' });
      expect(outcome.status).toBe('completed');
    });

    it('forwards visualIndexCredentials into search_visual so a TwelveLabs-indexed project can answer', async () => {
      let seenBody: Record<string, unknown> = {};
      const executor = createSidecarExecutor({
        baseUrl: 'http://x',
        visualIndexCredentials: () => ({ twelveLabsKey: 'tl-secret' }),
        fetchFn: fetchStub({ ok: true, json: { available: true, packets: [] } }, (_url, init) => {
          seenBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        }),
      });
      await executor.run(call('search_visual', { query: 'x' }), ctx);
      expect(seenBody.twelveLabsKey).toBe('tl-secret');
    });

    it('uses the hostTranscribe override for transcribe and never hits the sidecar', async () => {
      let sidecarHit = false;
      const words = [{ text: 'hello', start: 0, end: 0.4 }];
      const executor = createSidecarExecutor({
        baseUrl: 'http://x',
        fetchFn: fetchStub({ ok: true, json: { words: [] } }, () => {
          sidecarHit = true;
        }),
        hostTranscribe: async (_project, assetId) => {
          expect(assetId).toBe('a1');
          return { status: 'completed', summary: 'Transcribed 1 timed word', data: { words } };
        },
      });
      const outcome = await executor.run(call('transcribe', { assetId: 'a1' }), ctx);
      expect(sidecarHit).toBe(false);
      expect(outcome.status).toBe('completed');
      expect((outcome.data as { words: unknown }).words).toEqual(words);
    });

    it('fails honestly when the music host override is absent', async () => {
      // The browser surface and every test build have no host override. The tool
      // must SAY it cannot run — a fabricated track list is the failure mode this
      // arm exists to prevent, and it is the one most likely to rot (ADR 0118).
      const executor = createSidecarExecutor({
        baseUrl: 'http://x',
        fetchFn: fetchStub({ ok: true, json: {} }),
      });
      for (const name of ['search_music', 'add_music']) {
        const outcome = await executor.run(call(name, { query: 'calm', remoteId: 'ov-1' }), ctx);
        expect(outcome.status).toBe('failed');
        expect(outcome.summary).toContain('desktop app');
        expect(outcome.data).toBeUndefined();
      }
    });

    it('never reaches the sidecar for a music tool', async () => {
      // The provider connection lives in the trusted host. A sidecar round-trip
      // here would mean the key or the URL had leaked a process boundary.
      let sidecarHit = false;
      const executor = createSidecarExecutor({
        baseUrl: 'http://x',
        fetchFn: fetchStub({ ok: true, json: {} }, () => {
          sidecarHit = true;
        }),
        hostMusicSearch: async () => ({ status: 'completed', summary: 'ok', data: { tracks: [] } }),
        hostAddMusic: async () => ({ status: 'completed', summary: 'ok', data: {} }),
      });
      await executor.run(call('search_music', { query: 'calm' }), ctx);
      await executor.run(call('add_music', { remoteId: 'ov-1' }), ctx);
      expect(sidecarHit).toBe(false);
    });

    it('forwards the query and limit to the music host', async () => {
      let seen: { query: string; limit: number | undefined } | null = null;
      const executor = createSidecarExecutor({
        baseUrl: 'http://x',
        fetchFn: fetchStub({ ok: true, json: {} }),
        hostMusicSearch: async (query, limit) => {
          seen = { query, limit };
          return { status: 'completed', summary: 'ok', data: { tracks: [] } };
        },
      });
      await executor.run(call('search_music', { query: 'calm piano', limit: 5 }), ctx);
      expect(seen).toEqual({ query: 'calm piano', limit: 5 });
    });

    it('forwards every declared add_music placement argument to the host', async () => {
      // `atSeconds` and `duckUnderTrackId` are advertised on the tool and in the
      // skill text. Accepting them and then dropping them here would place a
      // full-gain bed at 0 s while the run reported it placed and ducked.
      let seen: Record<string, unknown> | null = null;
      const executor = createSidecarExecutor({
        baseUrl: 'http://x',
        fetchFn: fetchStub({ ok: true, json: {} }),
        hostAddMusic: async (_project, args) => {
          seen = { ...args };
          return { status: 'completed', summary: 'ok', data: {} };
        },
      });
      await executor.run(
        call('add_music', {
          remoteId: 'ov-1',
          atSeconds: 12,
          duckUnderTrackId: 'dialogue_1',
        }),
        ctx,
      );
      expect(seen).toEqual({ remoteId: 'ov-1', atSeconds: 12, duckUnderTrackId: 'dialogue_1' });
    });

    it('omits absent or out-of-contract placement arguments rather than passing junk', async () => {
      // A negative start is clamped to 0 (both builders clamp anyway); a blank
      // sidechain is "not requested", not a duck under "".
      let seen: Record<string, unknown> | null = null;
      const executor = createSidecarExecutor({
        baseUrl: 'http://x',
        fetchFn: fetchStub({ ok: true, json: {} }),
        hostAddMusic: async (_project, args) => {
          seen = { ...args };
          return { status: 'completed', summary: 'ok', data: {} };
        },
      });
      await executor.run(
        call('add_music', { remoteId: 'ov-1', atSeconds: -3, duckUnderTrackId: '   ' }),
        ctx,
      );
      expect(seen).toEqual({ remoteId: 'ov-1', atSeconds: 0 });
    });

    it("surfaces the host's own failure sentence rather than a generic one", async () => {
      // A user told only "something went wrong" cannot tell a rate limit from an
      // outage — and the model would retry the one case where retrying is wrong.
      const executor = createSidecarExecutor({
        baseUrl: 'http://x',
        fetchFn: fetchStub({ ok: true, json: {} }),
        hostMusicSearch: async () => ({
          status: 'failed',
          summary: 'Too many searches in a row. Try again in a moment.',
        }),
      });
      const outcome = await executor.run(call('search_music', { query: 'calm' }), ctx);
      expect(outcome.status).toBe('failed');
      expect(outcome.summary).toContain('Too many searches');
    });

    it('reports a refused non-commercial track with the reason, not silently', async () => {
      const executor = createSidecarExecutor({
        baseUrl: 'http://x',
        fetchFn: fetchStub({ ok: true, json: {} }),
        hostAddMusic: async () => ({
          status: 'failed',
          summary: "This track can't be used in monetized videos.",
        }),
      });
      const outcome = await executor.run(call('add_music', { remoteId: 'ov-1' }), ctx);
      expect(outcome.status).toBe('failed');
      expect(outcome.summary).toContain('monetized');
    });

    it('passes undefined assetId to hostTranscribe when the call omits it', async () => {
      const executor = createSidecarExecutor({
        baseUrl: 'http://x',
        fetchFn: fetchStub({ ok: true, json: { words: [] } }),
        hostTranscribe: async (_project, assetId) => {
          expect(assetId).toBeUndefined();
          return { status: 'completed', summary: 'Transcribed 0 timed words', data: { words: [] } };
        },
      });
      const outcome = await executor.run(call('transcribe', {}), ctx);
      expect(outcome.status).toBe('completed');
    });

    it('falls through to the sidecar /transcribe route when hostTranscribe returns null', async () => {
      let seenUrl = '';
      const executor = createSidecarExecutor({
        baseUrl: 'http://x',
        fetchFn: fetchStub(
          { ok: true, json: { words: [{ text: 'hi', start: 0, end: 0.2 }] } },
          (url) => {
            seenUrl = url;
          },
        ),
        // null == local whisper-cli selected: the host declines, engine handles it.
        hostTranscribe: async () => null,
      });
      const outcome = await executor.run(call('transcribe', { assetId: 'a1' }), ctx);
      expect(seenUrl).toBe('http://x/transcribe');
      expect(outcome.status).toBe('completed');
    });

    it('reports the sidecar /transcribe route returning no timed words as failed honestly', async () => {
      const executor = createSidecarExecutor({
        baseUrl: 'http://x',
        fetchFn: fetchStub({ ok: true, json: { words: [] } }),
        hostTranscribe: async () => null,
      });
      const outcome = await executor.run(call('transcribe', { assetId: 'a1' }), ctx);
      expect(outcome.status).toBe('failed');
      expect(outcome.summary).toMatch(/no timed words/);
    });

    it('sends the measured size but never the waveform or thumbnails', async () => {
      // `peaks` is one float per waveform bucket: sending it cost every call megabytes AND
      // gave a rejected request something catastrophic to quote back (FastAPI validation
      // errors echo the entire body they refused). The SIZE must travel, though: a cut-out
      // is a matte in source pixels, and without `media.width/height` every engine route
      // over a masked clip refused to compile (engine-view.ts).
      const withMedia = {
        ...project,
        assets: project.assets.map((a) => ({
          ...a,
          media: {
            width: 1920,
            height: 1080,
            peaks: [0.1, 0.2, 0.3],
            thumbnailPaths: ['t.png'],
          },
        })),
      };
      let sent = '';
      const executor = createSidecarExecutor({
        baseUrl: 'http://x',
        fetchFn: fetchStub({ ok: true, json: { assetId: 'a1', cuts: [] } }, (_url, init) => {
          sent = String(init.body);
        }),
      });
      await executor.run(call('detect_scenes', {}), { project: withMedia });
      expect(sent).not.toContain('peaks');
      expect(sent).not.toContain('thumbnailPaths');
      expect(sent).toContain('"width":1920');
      // The rest of the document still travels — this is a strip, not a summary.
      expect(sent).toContain(project.assets[0]!.id);
    });

    it('settles beats on silent footage as a warning carrying the engine reason', async () => {
      const reason = 'clip.mp4 has no audio track, so there are no beats to detect.';
      const executor = createSidecarExecutor({
        baseUrl: 'http://x',
        // Legacy route: a call that names no asset cannot ride the unified one.
        fetchFn: fetchStub({
          ok: true,
          json: { assetId: 'a1', beats: [], tempoBpm: null, reason },
        }),
      });
      const outcome = await executor.run(call('detect_beats'), ctx);
      // The run continues: `failed` here ended whole planned edits on video-only footage.
      expect(outcome.status).toBe('warning');
      expect(outcome.summary).toMatch(/has no audio track/);
      expect(outcome.data).toBeUndefined();
    });

    it('surfaces the engine sentence from a 4xx, not the raw JSON envelope', async () => {
      const executor = createSidecarExecutor({
        baseUrl: 'http://x',
        fetchFn: fetchStub({
          ok: false,
          status: 422,
          text: JSON.stringify({ detail: 'ffmpeg could not decode clip.mp4.' }),
        }),
      });
      const outcome = await executor.run(call('detect_scenes', {}), ctx);
      expect(outcome.status).toBe('failed');
      expect(outcome.summary).toBe('Analysis failed (422): ffmpeg could not decode clip.mp4.');
    });

    it('routes describe_footage to the deterministic one-asset enumeration endpoint', async () => {
      let seen: { url: string; body: Record<string, unknown> } = { url: '', body: {} };
      const executor = createSidecarExecutor({
        baseUrl: 'http://x',
        fetchFn: fetchStub({ ok: true, json: { available: true, packets: [] } }, (url, init) => {
          seen = { url, body: JSON.parse(String(init.body)) as Record<string, unknown> };
        }),
      });
      await executor.run(call('describe_footage', { assetId: 'a1' }), ctx);
      expect(seen.url).toBe('http://x/brain/visual/describe');
      expect(seen.body.assetId).toBe('a1');
      expect(seen.body).not.toHaveProperty('query');
    });

    it('routes map_footage to /brain/visual/footage-map and settles its digest', async () => {
      let seen: { url: string; body: Record<string, unknown> } = { url: '', body: {} };
      const executor = createSidecarExecutor({
        baseUrl: 'http://x',
        fetchFn: fetchStub(
          {
            ok: true,
            json: {
              available: true,
              chapters: [{ t0: 0, t1: 10, title: 'Intro' }],
              highlights: [],
            },
          },
          (url, init) => {
            seen = { url, body: JSON.parse(String(init.body)) as Record<string, unknown> };
          },
        ),
      });
      const outcome = await executor.run(call('map_footage', { refresh: true }), ctx);
      expect(seen.url).toBe('http://x/brain/visual/footage-map');
      expect(seen.body.refresh).toBe(true);
      expect(outcome.status).toBe('completed');
      expect(outcome.summary).toContain('Mapped 1 chapter');
    });

    it('drives index_media through the paced index loop to completion', async () => {
      let seenUrl = '';
      let seenBody: Record<string, unknown> = {};
      const executor = createSidecarExecutor({
        baseUrl: 'http://x',
        visualIndexCredentials: () => ({
          nvidiaKeys: 'secret-embedding-key',
          captionProvider: {
            kind: 'openai',
            model: 'vision-x',
            apiKey: 'secret-caption-key',
          },
        }),
        fetchFn: fetchStub(
          {
            ok: true,
            json: {
              available: true,
              jobId: 'visual-index-1',
              cursor: 1,
              total: 1,
              done: true,
              indexed: 4,
            },
          },
          (url, init) => {
            seenUrl = url;
            seenBody = JSON.parse(String(init.body)) as Record<string, unknown>;
          },
        ),
      });
      const outcome = await executor.run(call('index_media', { assetId: 'a1' }), ctx);
      expect(seenUrl).toBe('http://x/brain/visual/index');
      expect(seenBody).toMatchObject({
        projectId: project.id,
        project,
        assetIds: ['a1'],
        nvidiaKeys: 'secret-embedding-key',
        captionProvider: { model: 'vision-x' },
      });
      expect(outcome.status).toBe('completed');
      expect(outcome.summary).toContain('search_visual now');
    });

    it('indexes every visual asset when index_media omits assetId', async () => {
      let seenBody: Record<string, unknown> = {};
      const executor = createSidecarExecutor({
        baseUrl: 'http://x',
        fetchFn: fetchStub(
          {
            ok: true,
            json: { available: true, jobId: 'j', cursor: 1, total: 1, done: true, indexed: 0 },
          },
          (_url, init) => {
            seenBody = JSON.parse(String(init.body)) as Record<string, unknown>;
          },
        ),
      });
      await executor.run(call('index_media', {}), ctx);
      expect(seenBody).not.toHaveProperty('assetIds');
    });

    it('forwards a caller-supplied abort signal into the index loop', async () => {
      const executor = createSidecarExecutor({
        baseUrl: 'http://x',
        fetchFn: fetchStub({
          ok: true,
          json: { available: true, jobId: 'j', cursor: 1, total: 1, done: true, indexed: 0 },
        }),
      });
      const controller = new AbortController();
      const outcome = await executor.run(
        call('index_media', { assetId: 'a1' }),
        ctx,
        controller.signal,
      );
      expect(outcome.status).toBe('completed');
    });

    it('kicks a single slice and lets the background loop finish when wait:false', async () => {
      const executor = createSidecarExecutor({
        baseUrl: 'http://x',
        fetchFn: fetchStub({
          ok: true,
          json: { available: true, jobId: 'j', cursor: 1, total: 4, done: false, indexed: 1 },
        }),
      });
      const outcome = await executor.run(call('index_media', { assetId: 'a1', wait: false }), ctx);
      expect(outcome.status).toBe('completed');
      expect(outcome.summary).toContain('background');
    });

    it('drives index_media with no visualIndexCredentials configured (browser build)', async () => {
      let seenBody: Record<string, unknown> = {};
      const executor = createSidecarExecutor({
        baseUrl: 'http://x',
        fetchFn: fetchStub(
          {
            ok: true,
            json: { available: true, jobId: 'j', cursor: 1, total: 1, done: true, indexed: 0 },
          },
          (_url, init) => {
            seenBody = JSON.parse(String(init.body)) as Record<string, unknown>;
          },
        ),
      });
      await executor.run(call('index_media', { assetId: 'a1' }), ctx);
      expect(seenBody).not.toHaveProperty('nvidiaKeys');
      expect(seenBody).not.toHaveProperty('captionProvider');
    });
  });
});

describe('frameBody + unwrapFrame (get_frame)', () => {
  it('defaults time_seconds to 0 when the call omits it', () => {
    expect(frameBody(project, {})).toMatchObject({ project, time_seconds: 0 });
  });

  it('forwards timeSeconds/maxDimension/burnCaptions when given', () => {
    expect(
      frameBody(project, { timeSeconds: 4.5, maxDimension: 640, burnCaptions: true }),
    ).toMatchObject({ time_seconds: 4.5, max_dimension: 640, burn_captions: true });
  });

  it('treats a null/undefined response as an empty record rather than throwing', () => {
    const outcome = unwrapFrame({}, null);
    expect(outcome.status).toBe('failed');
  });

  it('fails honestly when the engine returns no base64 image or media type', () => {
    const outcome = unwrapFrame({}, {});
    expect(outcome.status).toBe('failed');
    expect(outcome.summary).toContain('missing');
  });

  it('fails honestly, naming the media type, when it is not one we forward', () => {
    const outcome = unwrapFrame({}, { base64: 'AAA=', media_type: 'image/gif' });
    expect(outcome.status).toBe('failed');
    expect(outcome.summary).toContain('image/gif');
  });

  it('settles a completed frame, defaulting width/height/duration when absent', () => {
    const outcome = unwrapFrame({}, { base64: 'AAA=', media_type: 'image/jpeg' });
    expect(outcome.status).toBe('completed');
    expect(outcome.data).toMatchObject({
      timeSeconds: 0,
      requestedTimeSeconds: 0,
      clamped: false,
      width: 0,
      height: 0,
      durationSeconds: undefined,
    });
    expect(outcome.images).toEqual([
      {
        mediaType: 'image/jpeg',
        base64: 'AAA=',
        label: 'the timeline at 0.00s',
        timelineSeconds: [0],
      },
    ]);
  });

  it('reports a clamped frame honestly when the engine served a different time than asked', () => {
    const outcome = unwrapFrame(
      { timeSeconds: 99 },
      {
        base64: 'AAA=',
        media_type: 'image/png',
        time_seconds: 10,
        width: 100,
        height: 200,
        duration_seconds: 10,
      },
    );
    expect(outcome.status).toBe('completed');
    expect(outcome.data).toMatchObject({
      timeSeconds: 10,
      requestedTimeSeconds: 99,
      clamped: true,
      width: 100,
      height: 200,
      durationSeconds: 10,
    });
    expect(outcome.summary).toContain('clamped from 99.00s');
  });
});

describe('session_context (B6.3)', () => {
  const full = {
    available: true,
    binSummary: '# Media bin summary\n## a1',
    sessionNote: '## note',
    corrections: '## no captions over faces',
    decisions: '## kept the cold open',
    soul: '# Working style',
    status: { available: true, exists: true },
  };

  it('routes to /brain/session-context with just the project id', async () => {
    let seen: { url: string; body: unknown } = { url: '', body: null };
    const executor = createSidecarExecutor({
      baseUrl: 'http://x',
      fetchFn: fetchStub({ ok: true, json: full }, (url, init) => {
        seen = { url, body: JSON.parse(String(init.body)) };
      }),
    });
    const outcome = await executor.run(call('session_context'), ctx);
    expect(seen.url).toBe('http://x/brain/session-context');
    expect(seen.body).toEqual({ projectId: project.id });
    expect(outcome.status).toBe('completed');
  });

  it("hands back every section verbatim so the model reads the user's own words", () => {
    const outcome = unwrapSessionContext(full);
    expect(outcome.status).toBe('completed');
    expect(outcome.summary).toContain('corrections');
    const data = outcome.data as Record<string, unknown>;
    expect(data.corrections).toBe('## no captions over faces');
    expect(data.soul).toBe('# Working style');
  });

  it('reports an empty project honestly instead of as a failure', () => {
    const outcome = unwrapSessionContext({ available: true });
    expect(outcome.status).toBe('completed');
    expect(outcome.summary).toContain('Nothing learned');
  });

  it('fails honestly when the brain is unavailable', () => {
    const outcome = unwrapSessionContext({ available: false, reason: 'projects_root is not set' });
    expect(outcome.status).toBe('failed');
    expect(outcome.summary).toContain('projects_root is not set');
  });

  it('fails honestly on a malformed payload rather than fabricating context', () => {
    expect(unwrapSessionContext({}).status).toBe('failed');
    expect(unwrapSessionContext(null).status).toBe('failed');
  });

  it('ignores non-string sections rather than leaking them into the prompt', () => {
    const outcome = unwrapSessionContext({ available: true, corrections: { junk: 1 }, soul: 7 });
    const data = outcome.data as Record<string, unknown>;
    expect(data.corrections).toBe('');
    expect(data.soul).toBe('');
    expect(outcome.summary).toContain('Nothing learned');
  });
});

describe('createSidecarExecutor', () => {
  it('POSTs custom-parameter calls to the legacy route and returns completed + data', async () => {
    let seenUrl = '';
    let seenBody = '';
    const executor = createSidecarExecutor({
      baseUrl: 'http://127.0.0.1:8765',
      fetchFn: fetchStub({ ok: true, json: { assetId: 'a1', ranges: [] } }, (url, init) => {
        seenUrl = url;
        seenBody = String(init.body);
      }),
    });
    const outcome = await executor.run(
      call('analyze_silence', { assetId: 'a1', noiseFloorDb: -35 }),
      ctx,
    );
    expect(seenUrl).toBe('http://127.0.0.1:8765/analyze-silence');
    expect(JSON.parse(seenBody)).toMatchObject({ asset_id: 'a1', noise_floor_db: -35 });
    expect(outcome).toMatchObject({ status: 'completed', summary: 'Found 0 silent ranges' });
  });

  it('routes a default-parameter call with an assetId through the unified /analyze (B1.4)', async () => {
    let seenUrl = '';
    let seenBody = '';
    const executor = createSidecarExecutor({
      baseUrl: 'http://127.0.0.1:8765',
      fetchFn: fetchStub(
        {
          ok: true,
          json: {
            assetId: 'a1',
            depth: 'standard',
            results: [{ kind: 'silence', status: 'ok', cached: false, result: { ranges: [] } }],
          },
        },
        (url, init) => {
          seenUrl = url;
          seenBody = String(init.body);
        },
      ),
    });
    const outcome = await executor.run(call('analyze_silence', { assetId: 'a1' }), ctx);
    expect(seenUrl).toBe('http://127.0.0.1:8765/analyze');
    expect(JSON.parse(seenBody)).toMatchObject({
      assetId: 'a1',
      kinds: ['silence'],
      projectId: project.id,
    });
    // The outcome data is the LEGACY payload shape consumers depend on.
    expect(outcome).toMatchObject({
      status: 'completed',
      summary: 'Found 0 silent ranges',
      data: { assetId: 'a1', ranges: [] },
    });
  });

  it('routes search_media to POST /brain/search with the live project inline (B2.2)', async () => {
    let seenUrl = '';
    let seenBody = '';
    const executor = createSidecarExecutor({
      baseUrl: 'http://127.0.0.1:8765',
      fetchFn: fetchStub(
        {
          ok: true,
          json: {
            available: true,
            hits: [{ type: 'transcript', start: 1, end: 2, snippet: '[hello]', score: 0.9 }],
          },
        },
        (url, init) => {
          seenUrl = url;
          seenBody = String(init.body);
        },
      ),
    });
    const outcome = await executor.run(call('search_media', { query: 'hello', limit: 3 }), ctx);
    expect(seenUrl).toBe('http://127.0.0.1:8765/brain/search');
    expect(JSON.parse(seenBody)).toMatchObject({
      projectId: project.id,
      query: 'hello',
      limit: 3,
    });
    expect(outcome).toMatchObject({ status: 'completed', summary: 'Found 1 match' });
  });

  it('routes find_similar to POST /brain/similar and reports blended ranking (B3.3)', async () => {
    let seenUrl = '';
    let seenBody = '';
    const executor = createSidecarExecutor({
      baseUrl: 'http://127.0.0.1:8765',
      fetchFn: fetchStub(
        {
          ok: true,
          json: {
            available: true,
            mode: 'blended',
            hits: [{ type: 'transcript', start: 1, end: 2, snippet: '[hook]', score: 0.9 }],
          },
        },
        (url, init) => {
          seenUrl = url;
          seenBody = String(init.body);
        },
      ),
    });
    const outcome = await executor.run(call('find_similar', { query: 'the hook', limit: 5 }), ctx);
    expect(seenUrl).toBe('http://127.0.0.1:8765/brain/similar');
    expect(JSON.parse(seenBody)).toMatchObject({
      projectId: project.id,
      query: 'the hook',
      limit: 5,
    });
    expect(outcome).toMatchObject({
      status: 'completed',
      summary: 'Found 1 match (semantic + keyword ranking)',
    });
  });

  it('routes detect_beats and summarizes the BPM', async () => {
    const executor = createSidecarExecutor({
      baseUrl: 'http://x',
      fetchFn: fetchStub({ ok: true, json: { beats: [0.5, 1.0], tempoBpm: 120, sections: [] } }),
    });
    const outcome = await executor.run(call('detect_beats'), ctx);
    expect(outcome.summary).toBe('Steady beat · 120 BPM · 0 sections');
  });

  it('fails honestly on a non-2xx sidecar response', async () => {
    const executor = createSidecarExecutor({
      baseUrl: 'http://x',
      fetchFn: fetchStub({ ok: false, status: 422, text: 'no audio asset' }),
    });
    const outcome = await executor.run(call('analyze_silence'), ctx);
    expect(outcome.status).toBe('failed');
    expect(outcome.summary).toMatch(/Analysis failed \(422\): no audio asset/);
  });

  it('reports render/export actions as not runnable from this surface', async () => {
    const executor = createSidecarExecutor({
      baseUrl: 'http://x',
      fetchFn: fetchStub({ ok: true }),
    });
    const outcome = await executor.run(call('render_preview'), ctx);
    expect(outcome.status).toBe('failed');
    expect(outcome.summary).toContain('Export dialog');
    // "use the Export dialog" alone is an instruction for someone with a mouse — the same
    // dead end run `369e8c82` hit with "Place it from the bin". Retrying must be closed off.
    expect(outcome.summary).toContain('Do not call it again');
  });

  it('returns cancelled when the run signal aborts mid-request', async () => {
    const controller = new AbortController();
    const fetchFn = (async (_url: unknown, init?: RequestInit) => {
      controller.abort();
      // Reject like a real fetch would when its signal aborts.
      const error = new Error('The operation was aborted.');
      error.name = 'AbortError';
      if (init?.signal?.aborted) throw error;
      throw error;
    }) as typeof fetch;
    const executor = createSidecarExecutor({ baseUrl: 'http://x', fetchFn });
    const outcome = await executor.run(call('detect_scenes'), ctx, controller.signal);
    expect(outcome).toMatchObject({ status: 'cancelled' });
  });

  it('short-circuits to cancelled when the signal was already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const fetchFn = (async (_url: unknown, init?: RequestInit) => {
      const error = new Error('aborted');
      error.name = 'AbortError';
      if (init?.signal?.aborted) throw error;
      return { ok: true, json: async () => ({}) } as Response;
    }) as typeof fetch;
    const executor = createSidecarExecutor({ baseUrl: 'http://x', fetchFn });
    const outcome = await executor.run(call('detect_scenes'), ctx, controller.signal);
    expect(outcome).toMatchObject({ status: 'cancelled' });
  });

  describe('a route the engine serialises (AL33)', () => {
    /** One scope result for the request in `body`, as `/review/temporal-evidence` answers. */
    const scopeBatch = (body: { requests: { requestId: string }[] }): unknown => {
      const settings = {
        identity: 'temporal-evidence:1920x1080@30:captions=true',
        presetId: 'temporal-evidence',
        width: 1920,
        height: 1080,
        fps: 30,
        burnCaptions: true,
      };
      const sample = {
        frame: 0,
        channel: 'luma',
        min: 0.1,
        max: 0.9,
        mean: 0.4,
        p10: 0.2,
        p50: 0.4,
        p90: 0.8,
        nearBlackRatio: 0,
        nearWhiteRatio: 0,
      };
      return {
        renderSettings: settings,
        results: [
          {
            schemaVersion: 1,
            requestId: body.requests[0]!.requestId,
            projectRevision: project.timeline.revision ?? 0,
            kind: 'scope',
            samples: [sample],
            renderSettings: settings,
          },
        ],
      };
    };

    /**
     * The engine's evidence route: one request at a time, each `workMs` of its own work
     * after the one before it finished. Records how many requests were in flight at once.
     */
    function serialEngine(workMs: number): { fetchFn: typeof fetch; peak: () => number } {
      let free: Promise<void> = Promise.resolve();
      let inFlight = 0;
      let peak = 0;
      const fetchFn = (async (_url: unknown, init?: RequestInit) => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        const turn = free.then(() => new Promise<void>((resolve) => setTimeout(resolve, workMs)));
        free = turn.catch(() => undefined);
        try {
          await new Promise<void>((resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              const error = new Error('aborted');
              error.name = 'AbortError';
              reject(error);
            });
            void turn.then(resolve);
          });
        } finally {
          inFlight -= 1;
        }
        const body = JSON.parse(String(init?.body)) as { requests: { requestId: string }[] };
        return { ok: true, status: 200, json: async () => scopeBatch(body) } as Response;
      }) as unknown as typeof fetch;
      return { fetchFn, peak: () => peak };
    }

    afterEach(() => {
      vi.useRealTimers();
    });

    it("starts each measure_color's timeout when it is sent, not while it waits for its siblings", async () => {
      // Run 15: six measure_color calls in one step; the engine answered them in turn, and
      // five of six timed out at 120 s waiting behind the others. Here each takes 80 ms of a
      // 100 ms budget: posted together, the second would time out at 160 ms.
      vi.useFakeTimers();
      const engine = serialEngine(80);
      const executor = createSidecarExecutor({
        baseUrl: 'http://x',
        fetchFn: engine.fetchFn,
        timeoutMs: 100,
      });
      const settled = Promise.all(
        ['clip_a', 'clip_b', 'clip_a'].map((clipId) =>
          executor.run(call('measure_color', { clipId }), ctx),
        ),
      );
      await vi.advanceTimersByTimeAsync(1_000);
      const outcomes = await settled;
      expect(outcomes.map((outcome) => outcome.status)).toEqual([
        'completed',
        'completed',
        'completed',
      ]);
      expect(engine.peak()).toBe(1);
    });

    it('a call stopped while it waits for its turn never reaches the engine', async () => {
      vi.useFakeTimers();
      let sent = 0;
      const engine = serialEngine(50);
      const fetchFn = (async (url: unknown, init?: RequestInit) => {
        sent += 1;
        return engine.fetchFn(url as string, init);
      }) as unknown as typeof fetch;
      const executor = createSidecarExecutor({ baseUrl: 'http://x', fetchFn, timeoutMs: 1_000 });
      const stop = new AbortController();
      const first = executor.run(call('measure_color', { clipId: 'clip_a' }), ctx);
      const stopped = executor.run(call('measure_color', { clipId: 'clip_b' }), ctx, stop.signal);
      await vi.advanceTimersByTimeAsync(10);
      stop.abort();
      await expect(stopped).resolves.toMatchObject({ status: 'cancelled' });
      expect(sent).toBe(1);
      // The line still moves: the next call goes once the first has settled.
      const next = executor.run(call('measure_color', { clipId: 'clip_b' }), ctx);
      await vi.advanceTimersByTimeAsync(200);
      await expect(first).resolves.toMatchObject({ status: 'completed' });
      await expect(next).resolves.toMatchObject({ status: 'completed' });
      expect(sent).toBe(2);
    });
  });

  it('reports a timeout as a failed call with the timeout budget', async () => {
    const fetchFn = (async (_url: unknown, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const error = new Error('aborted');
          error.name = 'AbortError';
          reject(error);
        });
      })) as unknown as typeof fetch;
    const executor = createSidecarExecutor({ baseUrl: 'http://x', fetchFn, timeoutMs: 10 });
    const outcome = await executor.run(call('analyze_silence'), ctx);
    expect(outcome.status).toBe('failed');
    expect(outcome.summary).toMatch(/timed out/);
  });

  it('gives understanding-backed tools a budget the work can actually fit in', async () => {
    // Regression: one 120s budget for every tool. A footage map asks an understanding
    // model for chapters, highlights and a summary of every asset — 409s for eleven —
    // so it was killed on every attempt, and the montage was built with no map at all.
    const budgets: number[] = [];
    const fetchFn = (async (_url: unknown, init?: RequestInit) => {
      init?.signal?.addEventListener('abort', () => {
        /* record only; the promise below settles first */
      });
      return { ok: true, json: async () => ({ available: true, assets: [] }) } as Response;
    }) as unknown as typeof fetch;
    const timers = vi.spyOn(globalThis, 'setTimeout');
    const executor = createSidecarExecutor({ baseUrl: 'http://x', fetchFn });
    const budgetFor = async (toolName: string): Promise<number> => {
      timers.mockClear();
      await executor.run(call(toolName), ctx);
      const seen = timers.mock.calls
        .map((invocation) => invocation[1])
        .filter((ms): ms is number => typeof ms === 'number' && ms >= 120_000);
      budgets.push(...seen);
      return Math.max(...seen);
    };
    const mapBudget = await budgetFor('map_footage');
    // `describe_footage` walks the SAME hosted map on a TwelveLabs project, one asset at
    // a time. It ran at the default and was killed at 120.1s on an asset whose map took
    // 119.6s, so the run never read its footage at all (run a53b7c1f).
    const describeBudget = await budgetFor('describe_footage');
    const beatsBudget = await budgetFor('detect_beats');
    timers.mockRestore();
    // The long tools get minutes; the fast local one keeps the strict default, because
    // a beat grid that takes two minutes really is a fault.
    expect(mapBudget).toBeGreaterThan(120_000);
    expect(describeBudget).toBe(mapBudget);
    expect(beatsBudget).toBe(120_000);
    expect(budgets).toContain(120_000);
  });

  it("scales transcribe's budget with the asset's length, above the engine's whisper bound", async () => {
    // Recognition time grows with the audio: 263 s for a 415 s voiceover. The engine
    // bounds whisper at 2 s per audio second, so a fixed 900 s here would abort a
    // 20-minute interview the engine was still correctly transcribing.
    const fetchFn = (async () =>
      ({
        ok: true,
        json: async () => ({ words: [{ word: 'hi', start: 0, end: 0.5 }] }),
      }) as Response) as unknown as typeof fetch;
    const longProject = makeProject();
    longProject.assets.push({
      id: 'asset_interview',
      path: 'media/interview.m4a',
      kind: 'audio',
      durationSeconds: 1_200,
    });
    const timers = vi.spyOn(globalThis, 'setTimeout');
    const executor = createSidecarExecutor({ baseUrl: 'http://x', fetchFn });
    const budgetFor = async (assetId: string): Promise<number> => {
      timers.mockClear();
      await executor.run(call('transcribe', { assetId }), { project: longProject });
      return Math.max(
        ...timers.mock.calls
          .map((invocation) => invocation[1])
          .filter((ms): ms is number => typeof ms === 'number' && ms >= 120_000),
      );
    };
    const longBudget = await budgetFor('asset_interview');
    const shortBudget = await budgetFor('asset_1');
    timers.mockRestore();
    expect(longBudget).toBe(1_200 * 2_000 + 120_000);
    // A short clip keeps the fixed ceiling rather than a smaller one.
    expect(shortBudget).toBe(900_000);
  });

  it('surfaces a network error as a failed call with the cause', async () => {
    const fetchFn = (async () => {
      throw new Error('ECONNREFUSED');
    }) as unknown as typeof fetch;
    const executor = createSidecarExecutor({ baseUrl: 'http://x', fetchFn });
    const outcome = await executor.run(call('analyze_silence'), ctx);
    expect(outcome).toMatchObject({ status: 'failed' });
    expect(outcome.summary).toMatch(/ECONNREFUSED/);
  });

  it('tells the model what to do when the engine socket is refused', async () => {
    // The captured run took 35 tool failures as `"<tool>" failed: fetch failed` — undici's
    // message for a dead socket, with the real code one level down in `cause` and the base
    // URL nowhere. The model cannot tell that from a bad argument, so it retried the same
    // call. The card now says it plainly; `data` (what the model reads) says what to do.
    const fetchFn = (async () => {
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
    }) as unknown as typeof fetch;
    const executor = createSidecarExecutor({ baseUrl: 'http://127.0.0.1:8765', fetchFn });
    const outcome = await executor.run(call('detect_beats'), ctx);
    expect(outcome.status).toBe('failed');
    // The editor's card: plain, and about the engine rather than about fetch.
    expect(outcome.summary).toBe(
      "The media engine is not responding — check that FramePilot's engine is running",
    );
    const modelFacing = String(outcome.data);
    expect(modelFacing).toContain('http://127.0.0.1:8765');
    expect(modelFacing).toContain('ECONNREFUSED');
    expect(modelFacing).toContain('retry this call once');
    expect(modelFacing).toContain('not about your arguments');
    // Transient by nature: nothing here may be banked as a permanent refusal
    // (see `deterministicFailureKey` / `mergeFailureKeys`).
    expect(outcome).not.toHaveProperty('deterministicFailure');
  });

  it('names the transport codes undici hides behind "fetch failed"', () => {
    for (const code of ['ENOTFOUND', 'ECONNRESET', 'EAI_AGAIN', 'UND_ERR_SOCKET']) {
      const described = describeTransportFailure(
        'get_frame',
        Object.assign(new TypeError('fetch failed'), { cause: { code } }),
        'http://x',
      );
      expect(described).toContain(code);
    }
    // A bare `fetch failed` with no cause still gets the instruction, just no code.
    expect(
      describeTransportFailure('get_frame', new TypeError('fetch failed'), 'http://x'),
    ).toContain('(connection failed)');
  });

  it('leaves a non-transport error reading exactly as it did', () => {
    // Only the unreachable-engine shape is rewritten; an engine that answered with a real
    // fault must keep saying what the fault was.
    expect(describeTransportFailure('x', new Error('boom'), 'http://x')).toBeUndefined();
    expect(describeTransportFailure('x', 'boom', 'http://x')).toBeUndefined();
  });

  it('stringifies a non-Error rejection into the failure summary', async () => {
    const fetchFn = (async () => {
      // Some transports reject with plain values — the summary must still be honest.
      throw 'socket hang up';
    }) as unknown as typeof fetch;
    const executor = createSidecarExecutor({ baseUrl: 'http://x', fetchFn });
    const outcome = await executor.run(call('analyze_silence'), ctx);
    expect(outcome.summary).toBe('"analyze_silence" failed: socket hang up');
  });

  it('falls back to the global fetch when none is injected', async () => {
    const original = globalThis.fetch;
    globalThis.fetch = fetchStub({ ok: true, json: { ranges: [] } });
    try {
      const executor = createSidecarExecutor({ baseUrl: 'http://x' });
      const outcome = await executor.run(call('analyze_silence'), ctx);
      expect(outcome.status).toBe('completed');
    } finally {
      globalThis.fetch = original;
    }
  });
});

describe('createSidecarExecutor — analysis budget (B5.4)', () => {
  it('leaves a call the caps do not name unaffected by the budget', async () => {
    const budget = createAnalysisBudget();
    const executor = createSidecarExecutor({
      baseUrl: 'http://127.0.0.1:8765',
      fetchFn: fetchStub({ ok: true, json: { available: true, hits: [] } }),
    });
    const outcome = await executor.run(call('search_media', { query: 'hello' }), {
      project,
      analysisBudget: budget,
    });
    expect(outcome.status).toBe('completed');
    expect(budget.spend()).toEqual({ ffmpegSeconds: 0, transcriptionMinutes: 0 });
  });

  it('charges a capped call so the run cannot spend the ceiling twice', async () => {
    // This assertion used to say only `status === 'completed'`, which passed for the two
    // years the budget was threaded through this executor and read by nothing. The
    // end-to-end enforcement lives in `kernel/cost/analysis-caps.enforcement.test.ts`;
    // this is the local guard that the SHIPPED executor is the thing doing the charging.
    let clock = 0;
    const budget = createAnalysisBudget();
    const executor = createSidecarExecutor({
      baseUrl: 'http://127.0.0.1:8765',
      fetchFn: fetchStub({ ok: true, json: { assetId: 'a1', ranges: [] } }, () => {
        clock += 2_500;
      }),
      now: () => clock,
    });
    const outcome = await executor.run(
      call('analyze_silence', { assetId: 'a1', noiseFloorDb: -35 }),
      { project, analysisBudget: budget },
    );
    expect(outcome.status).toBe('completed');
    expect(budget.spend().ffmpegSeconds).toBe(2.5);
  });
});

describe('outcomeFromExecutorError', () => {
  it('maps aborts to cancelled and non-Error rejections to a stringified failure', () => {
    expect(outcomeFromExecutorError(call('detect_scenes'), new Error('x'), true)).toMatchObject({
      status: 'cancelled',
    });
    expect(outcomeFromExecutorError(call('detect_scenes'), 'boom', false)).toEqual({
      status: 'failed',
      summary: '"detect_scenes" failed: boom',
      data: 'boom',
    });
  });
});

describe('D2 — sourcing follows the project frame', () => {
  it('reads the orientation a project implies', () => {
    // Every search_stock call in the captured run asked for `landscape`, against a brief
    // whose MASTER SPECIFICATION opened "Format: 9:16 vertical".
    expect(projectOrientation(makeProject({ resolution: { width: 1080, height: 1920 } }))).toBe(
      'portrait',
    );
    expect(projectOrientation(makeProject({ resolution: { width: 1920, height: 1080 } }))).toBe(
      'landscape',
    );
    expect(projectOrientation(makeProject({ resolution: { width: 1080, height: 1080 } }))).toBe(
      'square',
    );
  });

  it('guesses nothing when the project has no frame', () => {
    // A project with no resolution keeps the provider's default. Inventing one from the
    // prose is how you fail runs that did the work.
    const frameless = { ...makeProject(), resolution: undefined } as never;
    expect(projectOrientation(frameless)).toBeUndefined();
    const degenerate = { ...makeProject(), resolution: { width: 0, height: 0 } } as never;
    expect(projectOrientation(degenerate)).toBeUndefined();
  });
});

describe('D1 — a machine reason the model can act on', () => {
  it('expands not_indexed into an instruction that closes the loop', () => {
    // The engine answered the bare token `not_indexed`, so the model read
    // '"describe_footage": not_indexed' — no instruction in it. The captured run called
    // describe_footage eleven times across two turns and learned nothing either time.
    const guidance = visualReasonGuidance('not_indexed');
    expect(guidance).toContain('do not call this again');
    expect(guidance).toContain('get_frame');
    expect(guidance).not.toBe('not_indexed');
  });

  it('expands pegasus_unavailable', () => {
    expect(visualReasonGuidance('pegasus_unavailable')).toContain('could not inspect');
  });

  it('passes an unrecognized reason through untouched', () => {
    expect(visualReasonGuidance('quota_exhausted')).toBe('quota_exhausted');
    // ...including when a tool asks for its own wording: an override table must not
    // become a place where an unknown token gets swallowed or invented for.
    expect(visualReasonGuidance('quota_exhausted', 'map_footage')).toBe('quota_exhausted');
    expect(visualReasonGuidance('invalid_api_key', 'map_footage')).toBe('invalid_api_key');
  });

  it('keeps describe_footage wording while giving map_footage its own', () => {
    const describing = visualReasonGuidance('not_indexed', 'describe_footage');
    // describe_footage has no override, so it still gets the shared sentence verbatim.
    expect(describing).toBe(visualReasonGuidance('not_indexed'));
    expect(describing).toContain('nothing to describe yet');
    const mapping = visualReasonGuidance('not_indexed', 'map_footage');
    expect(mapping).not.toBe(describing);
    expect(mapping).toContain('chapters or highlights');
    expect(mapping).toContain('do not call this again');
  });

  it('gives a tool with no override the shared sentence rather than the raw token', () => {
    expect(visualReasonGuidance('not_indexed', 'search_visual')).toBe(
      visualReasonGuidance('not_indexed'),
    );
  });

  it('reaches the model through the warning outcome', () => {
    const outcome = unwrapVisualSearch('describe_footage', {
      available: true,
      packets: [],
      backend: 'twelvelabs',
      reason: 'not_indexed',
    });
    expect(outcome.status).toBe('warning');
    expect(outcome.summary).toContain('do not call this again');
  });
});
