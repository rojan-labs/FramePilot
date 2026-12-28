/**
 * Tests for the evidence store (plan/AGENT-TASK-MEMORY.md §3.4, ADR 0075).
 *
 * The store carries two obligations that the memo it replaces could not hold at once:
 * it must never re-execute a read it already answered, AND it must always hand the data
 * back. Most of what follows pins the second, because that is the half that was broken.
 */
import { describe, expect, it } from 'vitest';
import {
  EVIDENCE_PREVIEW_CHARS,
  EVIDENCE_RECALL_CHARS,
  EvidenceStore,
  evidenceScopeFor,
} from './evidence-store.js';

const words = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ word: `word${i}`, start: i, end: i + 1 }));

const put = (store: EvidenceStore, over: Partial<Parameters<EvidenceStore['put']>[0]> = {}) =>
  store.put({
    key: 'get_transcript:{}',
    source: 'get_transcript',
    descriptor: 'Reading the transcript',
    data: words(200),
    ...over,
  });

describe('evidenceScopeFor', () => {
  it('treats source material as surviving a timeline change', () => {
    expect(evidenceScopeFor('get_transcript')).toBe('revision_independent');
    expect(evidenceScopeFor('map_footage')).toBe('revision_independent');
    expect(evidenceScopeFor('analyze_silence')).toBe('revision_independent');
  });

  it('treats arrangement — and anything unknown — as timeline-dependent', () => {
    expect(evidenceScopeFor('get_timeline')).toBe('timeline_dependent');
    expect(evidenceScopeFor('get_clips')).toBe('timeline_dependent');
    expect(evidenceScopeFor('some_future_tool')).toBe('timeline_dependent');
  });
});

describe('storing and looking up', () => {
  it('files a payload under a handle and finds it by key or handle', () => {
    const store = new EvidenceStore();
    const entry = put(store);
    expect(entry.id).toBe('ev_1');
    expect(store.lookup('get_transcript:{}')).toBe(entry);
    expect(store.byHandle('ev_1')).toBe(entry);
    expect(store.size()).toBe(1);
    expect(store.entries()).toEqual([entry]);
  });

  it('returns the existing entry rather than reissuing a handle', () => {
    const store = new EvidenceStore();
    const first = put(store);
    const second = put(store, { data: words(5) });
    expect(second).toBe(first);
    expect(store.size()).toBe(1);
  });

  it('issues distinct handles for distinct calls', () => {
    const store = new EvidenceStore();
    expect(put(store).id).toBe('ev_1');
    expect(put(store, { key: 'get_timeline:{}', source: 'get_timeline' }).id).toBe('ev_2');
  });

  it('has nothing to offer for an unknown key or handle', () => {
    const store = new EvidenceStore();
    expect(store.lookup('nope')).toBeUndefined();
    expect(store.byHandle('ev_9')).toBeUndefined();
  });
});

describe('preview — what a read or a memo hit puts in the log', () => {
  it('carries real content and points at the handle when it truncates', () => {
    const store = new EvidenceStore();
    const entry = put(store);
    const preview = store.preview(entry);
    expect(preview).toContain('word0');
    expect(preview).toContain('recall_evidence');
    expect(preview).toContain('ev_1');
    expect(preview.length).toBeLessThan(EVIDENCE_PREVIEW_CHARS + 120);
  });

  it('shows the digest of the tool in place of the payload when there is one', () => {
    const store = new EvidenceStore();
    const entry = put(store);
    expect(store.preview(entry, '3 clips')).toBe('3 clips');
    expect(store.preview(entry, 'x'.repeat(5000))).toContain('recall_evidence');
  });

  it('leaves a small payload whole', () => {
    const store = new EvidenceStore();
    const entry = put(store, { data: { durationSeconds: 364 } });
    expect(store.preview(entry)).toBe('{"durationSeconds":364}');
  });

  it('renders a string payload as itself', () => {
    const store = new EvidenceStore();
    expect(store.preview(put(store, { data: 'plain text' }))).toBe('plain text');
  });

  it('falls back to String() for a payload JSON.stringify silently drops, not just throws', () => {
    // JSON.stringify(undefined) returns `undefined` (no throw) — a distinct failure
    // mode from the cyclic-reference case below, which throws. Both must still render
    // as text a model can read, never a crash or a literal empty string.
    const store = new EvidenceStore();
    expect(store.preview(put(store, { data: undefined }))).toBe('undefined');
  });

  it('survives a payload JSON cannot represent', () => {
    const store = new EvidenceStore();
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(store.preview(put(store, { data: cyclic }))).toContain('object');
  });
});

describe('recall — the path back to what the run already read', () => {
  it('returns more than the preview did', () => {
    const store = new EvidenceStore();
    put(store, { data: words(2000) });
    const recalled = store.recall('ev_1')!;
    expect(recalled.length).toBeGreaterThan(EVIDENCE_PREVIEW_CHARS);
    expect(recalled.length).toBeLessThan(EVIDENCE_RECALL_CHARS + 120);
  });

  it('narrows an array payload to the entries that match', () => {
    const store = new EvidenceStore();
    put(store, { data: words(500) });
    const recalled = store.recall('ev_1', 'word37')!;
    expect(recalled).toContain('word37');
    expect(recalled).not.toContain('word480');
  });

  it('narrows a WRAPPED list payload by record, not by newline', () => {
    // `get_timeline_map` returns `{ spans, duration, revision }`. JSON.stringify emits no
    // newlines, so the line split made the whole 42-clip payload ONE part: a query either
    // matched the entire blob (handing back the same truncated head the preview already
    // showed) or matched nothing. A run trying to check clip 30's source in-point could
    // not reach it by any query.
    const spans = Array.from({ length: 42 }, (_, i) => ({
      clipId: `clip_${i}`,
      sourceStart: i * 0.6,
      sourceEnd: i * 0.6 + 0.5,
    }));
    const store = new EvidenceStore();
    put(store, { source: 'get_timeline_map', data: { spans, duration: 21.867, revision: 12 } });
    const recalled = store.recall('ev_1', 'clip_30')!;
    expect(recalled).toContain('clip_30');
    expect(recalled).not.toContain('clip_2"');
    expect(recalled.length).toBeLessThan(EVIDENCE_RECALL_CHARS);
  });

  it('filters by record even when a payload holds SEVERAL record lists', () => {
    // The old `arrays.length === 1` guard sent any two-array payload down the single-line
    // JSON path, where the only matchable part is the whole blob. That covered the two
    // reads a caption run depends on — `discover_caption_styles` (fonts + templates +
    // compositionFields) and `get_mapped_transcript` (words + runs) — so every query
    // against them reported no match at all. Flattening drops nothing: an unmatched
    // sibling list is simply not part of THIS answer.
    const store = new EvidenceStore();
    put(store, { data: { clips: [{ id: 'c1' }], tracks: [{ id: 't1' }] } });
    const recalled = store.recall('ev_1', 'c1')!;
    expect(recalled).toContain('c1');
    expect(recalled).not.toContain('t1');
    expect(store.recall('ev_1', 't1')).toContain('t1');
  });

  it('matches a keyword-bag query on ANY of its words', () => {
    // The regression that stalled the caption run: the whole query was one literal
    // needle, so `captionStyle track layer_caption_4 style` could only match if that
    // exact 45-character string sat inside a single record. It never does — the run's
    // only retrieval surface answered every correct question with "no match".
    const store = new EvidenceStore();
    put(store, {
      source: 'get_timeline',
      data: {
        tracks: [
          { id: 'layer_caption_4', captionStyle: { templateId: 'headline' } },
          { id: 'video_main', clips: [] },
        ],
        revision: 749,
      },
    });
    const recalled = store.recall('ev_1', 'captionStyle track layer_caption_4 style template')!;
    expect(recalled).toContain('headline');
    expect(recalled).not.toContain('No part of');
  });

  it('ranks a whole-phrase hit above scattered keyword hits', () => {
    const store = new EvidenceStore();
    put(store, {
      data: [{ note: 'accent lives here and gold sits far away' }, { note: 'gold accent' }],
    });
    const recalled = store.recall('ev_1', 'gold accent')!;
    // Both records match on words; only the second carries the phrase, so it leads.
    expect(recalled.indexOf('gold accent')).toBeLessThan(recalled.indexOf('far away'));
  });

  it('handles an object payload that is not a list of anything', () => {
    // `get_selected_range` and friends hold no records at all; the query must still work
    // rather than treating "no records" as "no match".
    const store = new EvidenceStore();
    put(store, { data: { start: 3.5, end: 9.25 } });
    expect(store.recall('ev_1', 'end')).toContain('9.25');
  });

  it('falls back to the line split so a query can still reach a scalar sibling field', () => {
    const store = new EvidenceStore();
    put(store, { data: { templates: [{ id: 'punchline' }], matched: 51, returned: 20 } });
    expect(store.recall('ev_1', 'matched')).toContain('51');
  });

  it('pages past the recall budget instead of re-serving the same head', () => {
    // Three recalls of the caption-style catalog returned the identical head, cut mid
    // template, because there was no argument that could reach the tail. A truncation the
    // caller cannot page past is the same deadlock as a memo that withholds its data.
    const store = new EvidenceStore();
    put(store, { data: 'x'.repeat(EVIDENCE_RECALL_CHARS * 2) });
    const head = store.recall('ev_1')!;
    expect(head).toContain(`offset ${EVIDENCE_RECALL_CHARS}`);
    const tail = store.recall('ev_1', undefined, EVIDENCE_RECALL_CHARS)!;
    expect(tail).not.toContain('truncated');
    expect(head.startsWith('x'.repeat(100))).toBe(true);
    expect(tail.length).toBe(EVIDENCE_RECALL_CHARS);
  });

  it('says so plainly when an offset is past the end', () => {
    const store = new EvidenceStore();
    put(store, { data: 'short' });
    expect(store.recall('ev_1', undefined, 9_000)).toContain('past the end');
  });

  it('pages a FILTERED result too, so a narrow query is not itself a dead end', () => {
    const store = new EvidenceStore();
    put(store, { source: 'get_clips', data: { clips: words(4000) } });
    const first = store.recall('ev_1', 'word')!;
    expect(first).toContain('truncated at');
    const second = store.recall('ev_1', 'word', EVIDENCE_RECALL_CHARS)!;
    expect(second).not.toBe(first);
  });

  it('narrows a text payload line by line, case-insensitively', () => {
    const store = new EvidenceStore();
    put(store, { data: 'The Hook lands here\nfiller\nanother line' });
    expect(store.recall('ev_1', 'hook')).toBe('The Hook lands here');
  });

  it('says plainly when nothing matches rather than inventing an answer', () => {
    const store = new EvidenceStore();
    put(store, { data: words(10) });
    expect(store.recall('ev_1', 'nothing-like-this')).toContain('No part of ev_1');
  });

  it('treats a blank query as no query', () => {
    const store = new EvidenceStore();
    put(store, { data: 'content' });
    expect(store.recall('ev_1', '   ')).toBe('content');
  });

  it('returns undefined for an unknown handle, so the caller can say so', () => {
    expect(new EvidenceStore().recall('ev_404')).toBeUndefined();
  });
});

describe('invalidation is scoped to what actually changed', () => {
  const seeded = () => {
    const store = new EvidenceStore();
    store.put({
      key: 'get_transcript:{}',
      source: 'get_transcript',
      descriptor: 'transcript',
      data: words(5),
    });
    store.put({
      key: 'map_footage:{}',
      source: 'map_footage',
      descriptor: 'footage map',
      data: { chapters: 35 },
    });
    store.put({
      key: 'get_timeline:{}',
      source: 'get_timeline',
      descriptor: 'timeline',
      data: { tracks: [] },
    });
    return store;
  };

  it('a cut drops the arrangement and keeps the source material', () => {
    const store = seeded();
    expect(store.invalidate(['ripple_delete'])).toBe(1);
    expect(store.entries().map((e) => e.source)).toEqual(['get_transcript', 'map_footage']);
  });

  it('rewriting the transcript drops transcript evidence too', () => {
    const store = seeded();
    store.invalidate(['set_transcript']);
    expect(store.entries().map((e) => e.source)).toEqual(['map_footage']);
  });

  it('frees the handle as well as the key, so a stale id cannot be recalled', () => {
    const store = seeded();
    const timeline = store.lookup('get_timeline:{}')!;
    store.invalidate(['delete_range']);
    expect(store.byHandle(timeline.id)).toBeUndefined();
    expect(store.recall(timeline.id)).toBeUndefined();
  });

  /**
   * …but it remembers that the handle WAS one. Run `137d8fd0` made 27 recalls that came
   * back "no such handle" for ids the run had genuinely issued and then invalidated —
   * `ev_25` answered at 18:26 and gone by 18:29 — and the model, holding a real
   * reference, re-ran reconnaissance rather than the one tool that would refresh it.
   */
  it('remembers what an expired handle was, and what would refresh it', () => {
    const store = seeded();
    const timeline = store.lookup('get_timeline:{}')!;
    store.invalidate(['delete_range']);
    expect(store.expiredHandle(timeline.id)).toEqual({
      id: timeline.id,
      descriptor: 'timeline',
      source: 'get_timeline',
      staledBy: 'delete_range',
    });
  });

  /**
   * AL29. A handle the run handed out and then retired has to be answered as retired, and by
   * which edit. Harness run 11 answered `ev_12` with "No color evidence exists".
   */
  it('remembers which clip a retired reading was about, and which tool retired it', () => {
    const store = new EvidenceStore();
    const reading = store.put({
      key: 'measure_color:{"clipId":"shot_a"}',
      source: 'measure_color',
      descriptor: 'Measure color driver.mp4',
      data: { clipId: 'shot_a', projectRevision: 40 },
    });
    store.invalidate(['apply_color_grade', 'apply_color_grade'], 'normalize_exposure');
    expect(store.expiredHandle(reading.id)).toEqual({
      id: reading.id,
      descriptor: 'Measure color driver.mp4',
      source: 'measure_color',
      clipId: 'shot_a',
      staledBy: 'normalize_exposure',
    });
    // Without a tool name, the distinct operation types stand in for it.
    const again = store.put({
      key: 'measure_color:{"clipId":"shot_a"}',
      source: 'measure_color',
      descriptor: 'Measure color driver.mp4',
      data: { clipId: 'shot_a', projectRevision: 40 },
    });
    expect(again.id).not.toBe(reading.id);
    store.invalidate(['apply_color_grade', 'apply_color_grade']);
    expect(store.expiredHandle(again.id)?.staledBy).toBe('apply_color_grade');
  });

  it('says nothing about a handle that never existed', () => {
    expect(seeded().expiredHandle('ev_999')).toBeUndefined();
  });

  it('does not tombstone a handle that is still live', () => {
    const store = seeded();
    const transcript = store.lookup('get_transcript:{}')!;
    store.invalidate(['ripple_delete']);
    expect(store.byHandle(transcript.id)).toBeDefined();
    expect(store.expiredHandle(transcript.id)).toBeUndefined();
  });

  /**
   * The regression this store's classification fix was for. A beat-synced montage applies
   * one cut per beat; while `detect_beats`, `index_media` and `list_assets` were missing
   * from the old revision-independent allowlist, the FIRST cut evicted all three and the
   * run re-ran them — then re-ran them again after the next cut, for the whole montage.
   */
  describe('a beat-synced montage keeps its analysis across every cut', () => {
    const montage = () => {
      const store = new EvidenceStore();
      store.put({
        key: 'detect_beats:{}',
        source: 'detect_beats',
        descriptor: 'beat map',
        data: { bpm: 128, beats: [0.47, 0.94, 1.41] },
      });
      store.put({
        key: 'index_media:{}',
        source: 'index_media',
        descriptor: 'media index',
        data: { indexed: 24 },
      });
      store.put({
        key: 'list_assets:{}',
        source: 'list_assets',
        descriptor: 'media bin',
        data: { assets: 24 },
      });
      store.put({
        key: 'describe_footage:{}',
        source: 'describe_footage',
        descriptor: 'shot descriptions',
        data: { shots: 24 },
      });
      return store;
    };

    it('survives a cut with the beat map, media index, bin and shot descriptions intact', () => {
      const store = montage();
      expect(store.invalidate(['split_clip', 'add_clip', 'ripple_delete'])).toBe(0);
      expect(store.entries().map((e) => e.source)).toEqual([
        'detect_beats',
        'index_media',
        'list_assets',
        'describe_footage',
      ]);
    });

    it('survives thirty cuts, so the analysis is paid for exactly once', () => {
      const store = montage();
      for (let cut = 0; cut < 30; cut += 1) store.invalidate(['split_clip', 'add_transition']);
      expect(store.size()).toBe(4);
      expect(store.recall(store.lookup('detect_beats:{}')!.id)).toContain('128');
    });

    it('still drops the bin listing when an asset is actually added', () => {
      const store = montage();
      store.invalidate(['add_asset']);
      expect(store.entries().map((e) => e.source)).toEqual([
        'detect_beats',
        'index_media',
        'describe_footage',
      ]);
    });
  });

  it('reports nothing dropped when a patch touches nothing it holds', () => {
    const store = new EvidenceStore();
    store.put({
      key: 'get_transcript:{}',
      source: 'get_transcript',
      descriptor: 'transcript',
      data: words(3),
    });
    expect(store.invalidate(['delete_range'])).toBe(0);
    expect(store.size()).toBe(1);
  });
});

/**
 * The waste this pins: `invalidate` was handed the applied operation types and consulted
 * them only for the transcript and the bin, so EVERY `timeline_dependent` handle — a
 * rendered frame included — died on any applied patch. In one three-minute run the agent
 * added three empty tracks and re-rendered the frame at 2s after each of them, each render
 * ~1.2s plus the model turn wrapped around it, to look at a picture that had not changed.
 */
describe('invalidation reads the operation types for the timeline too', () => {
  const looked = () => {
    const store = new EvidenceStore();
    store.put({
      key: 'get_frame:{"timeSeconds":2}',
      source: 'get_frame',
      descriptor: 'frame at 2s',
      data: { image: 'base64…' },
    });
    store.put({
      key: 'get_timeline:{}',
      source: 'get_timeline',
      descriptor: 'timeline',
      data: { tracks: [{ id: 'video_1' }] },
    });
    return store;
  };

  it('keeps a rendered frame when the patch only added an empty track', () => {
    const store = looked();
    // An empty layer composites to nothing: every frame renders identically. The track
    // LISTING did change, so that evidence still goes.
    expect(store.invalidate(['add_layer'])).toBe(1);
    expect(store.entries().map((e) => e.source)).toEqual(['get_frame']);
  });

  it('drops the frame when the same patch also placed a clip', () => {
    const store = looked();
    // Facets are unioned across the batch: one picture-changing operation anywhere in the
    // patch makes the frame stale, whatever else rode along with it.
    expect(store.invalidate(['add_layer', 'add_clip'])).toBe(2);
    expect(store.size()).toBe(0);
  });

  it('drops the frame for a cut, exactly as before', () => {
    const store = looked();
    expect(store.invalidate(['ripple_delete'])).toBe(2);
    expect(store.size()).toBe(0);
  });

  it('treats an operation type it does not recognise as changing everything', () => {
    const store = looked();
    // The load-bearing default. A stale frame presented as the current edit is far worse
    // than a re-render, so a new operation in editor-core is expensive until someone
    // classifies it deliberately.
    expect(store.invalidate(['some_future_operation'])).toBe(2);
    expect(store.size()).toBe(0);
  });

  it('keeps everything when the patch only wrote project memory', () => {
    const store = looked();
    // `remember_preference` emits `set_ai_memory`, which no read tool returns and no
    // renderer reads. Recording a preference mid-edit used to cost the run its whole view.
    expect(store.invalidate(['set_ai_memory'])).toBe(0);
    expect(store.entries().map((e) => e.source)).toEqual(['get_frame', 'get_timeline']);
  });

  it('invalidates nothing when no operation was applied', () => {
    const store = looked();
    // A mutating tool can legitimately have nothing to do. Nothing applied, nothing stale.
    expect(store.invalidate([])).toBe(0);
    expect(store.size()).toBe(2);
  });
});

describe('bin evidence tracks the operations that really change the bin', () => {
  const binned = () => {
    const store = new EvidenceStore();
    store.put({
      key: 'list_assets:{}',
      source: 'list_assets',
      descriptor: 'media bin',
      data: { assets: 3 },
    });
    return store;
  };

  it('drops the listing when an asset is removed or refiled', () => {
    // Previously only `add_asset` counted, so a removed asset stayed in the cached bin
    // listing for the rest of the run and the model could cite an id the project no
    // longer had.
    expect(binned().invalidate(['remove_asset'])).toBe(1);
    expect(binned().invalidate(['move_asset'])).toBe(1);
    expect(binned().invalidate(['create_folder'])).toBe(1);
  });

  it('keeps the listing across a cut', () => {
    const store = binned();
    expect(store.invalidate(['ripple_delete', 'split_clip'])).toBe(0);
    expect(store.size()).toBe(1);
  });
});

/**
 * The editor switched a running agent's project from 9:16 to 16:9. The frame is not an
 * operation, so `invalidate` never saw it, and the next `get_project_state` was answered from
 * the store with the old 1080×1920.
 */
describe('invalidateProjectFrame', () => {
  const seeded = (): EvidenceStore => {
    const store = new EvidenceStore();
    put(store);
    store.put({
      key: 'get_project_state:{}',
      source: 'get_project_state',
      descriptor: 'project',
      data: {},
    });
    store.put({
      key: 'get_frame:{"t":1}',
      source: 'get_frame',
      descriptor: 'frame at 1s',
      data: {},
    });
    store.put({ key: 'list_assets:{}', source: 'list_assets', descriptor: 'bin', data: [] });
    store.put({ key: 'map_footage:{}', source: 'map_footage', descriptor: 'map', data: {} });
    return store;
  };

  it('retires every reading the frame shapes and keeps the words and the source material', () => {
    const store = seeded();
    expect(store.invalidateProjectFrame("the editor's project frame change")).toBe(3);
    expect(store.entries().map((e) => e.source)).toEqual(['get_transcript', 'map_footage']);
  });

  it('says what retired the reading, so a recall of the old handle has its remedy', () => {
    const store = seeded();
    const state = store.lookup('get_project_state:{}')!;
    store.invalidateProjectFrame("the editor's project frame change");
    expect(store.expiredHandle(state.id)).toMatchObject({
      source: 'get_project_state',
      staledBy: "the editor's project frame change",
    });
  });
});
