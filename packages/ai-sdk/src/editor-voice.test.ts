/**
 * Tests for the editor-voice boundary: internal ids, tool names and parameter names never
 * reach text an editor reads. The inputs are the sentences desktop runs actually showed
 * (`b1bfc5b9`, `09d97de5`, `88c8b27d`, `d837993c`), not invented ones.
 */
import { describe, expect, it } from 'vitest';
import type { Project } from '@framepilot/timeline-schema';
import { createEditorVoice } from './editor-voice.js';
import { createTurnEmitter } from './events.js';

const TOOL_NAMES = [
  'set_text_style',
  'add_text_layer',
  'add_transition',
  'move_clip',
  'set_element_animation',
  'create_shape_mask',
  'reframe_pan',
  'transcribe',
  'get_frame',
];
const PARAMETER_NAMES = ['xPercent', 'yPercent', 'sizePercent', 'fromClipId', 'toClipId', 'text'];

const project = (): Project =>
  ({
    schemaVersion: 25,
    id: 'p',
    assets: [
      {
        id: 'asset_raw_x59_first_flight_broll',
        path: 'media/raw_x59_first_flight_broll.mp4',
        kind: 'video',
      },
      { id: 'asset_spaced', path: 'media/My file_name here.mp4', kind: 'video' },
    ],
    timeline: {
      tracks: [
        {
          id: 'T1',
          type: 'overlay',
          clips: [
            {
              id: 'text__T1_600',
              assetId: '__text__',
              trackId: 'T1',
              start: 0.6,
              end: 5.8,
              sourceStart: 0,
              sourceEnd: 5.2,
              effects: [
                { id: 'text__T1_600__text', type: 'text', params: { text: 'N' }, keyframes: [] },
              ],
              keyframes: [],
            },
          ],
        },
        {
          id: 'layer_overlay_5',
          type: 'overlay',
          clips: [
            {
              id: 'shape__layer_overlay_5_9567',
              assetId: '__shape__',
              trackId: 'layer_overlay_5',
              start: 9.567,
              end: 9.7,
              sourceStart: 0,
              sourceEnd: 0.133,
              effects: [
                {
                  id: 'shape__layer_overlay_5_9567__shape',
                  type: 'shape',
                  params: { shape: 'rounded-rect' },
                  keyframes: [],
                },
              ],
              keyframes: [],
            },
          ],
        },
        {
          id: 'V1',
          type: 'video',
          clips: [
            {
              id: 'clip__V1_asset_raw_x59_first_flight_broll_22700',
              assetId: 'asset_raw_x59_first_flight_broll',
              trackId: 'V1',
              start: 0,
              end: 4,
              sourceStart: 22.7,
              sourceEnd: 26.7,
              effects: [],
              keyframes: [],
            },
          ],
        },
      ],
    },
  }) as unknown as Project;

const voice = () =>
  createEditorVoice({ toolNames: TOOL_NAMES, parameterNames: PARAMETER_NAMES, project: project() });

/** Anything shaped like an internal identifier. */
const IDENTIFIER =
  /[a-z0-9]+__[A-Za-z0-9_]+|\b[a-z]+_[a-z_]+\b|\b[a-z]+[A-Z][a-zA-Z]+\b|\bev_\d+\b/;

describe('editor voice — the sentences real runs showed', () => {
  it('rewrites the "Skipped" refusal from run b1bfc5b9 with no tool name, id or parameter', () => {
    const shown = voice().notice(
      'Refused "set_text_style": text__T1_600 already has the xPercent, yPercent you gave, ' +
        'so nothing changed — it is done.',
    );
    expect(shown).not.toMatch(IDENTIFIER);
    expect(shown).toContain('“N”');
    expect(shown).toContain('set text style');
  });

  it('names a clip by its footage and a shape by what it is', () => {
    const v = voice();
    expect(v.notice('Adjusted audio clip__V1_asset_raw_x59_first_flight_broll_22700')).toBe(
      'Adjusted audio raw_x59_first_flight_broll.mp4',
    );
    expect(v.notice('Add shape shape__layer_overlay_5_9567 · 9.567s–9.7s')).not.toMatch(IDENTIFIER);
  });

  it('drops the quotes around a quoted id and keeps the sentence', () => {
    const shown = voice().notice(
      'The start of "shape__layer_overlay_5_9567" is a cut on its own layer (21.7s). Use ' +
        'add_transition with fromClipId "shape__layer_overlay_5_9567" to cross.',
    );
    expect(shown).not.toMatch(IDENTIFIER);
    expect(shown).toContain('add transition');
    expect(shown).toContain('from clip id');
  });

  it('names a machine-shaped track id and leaves a lane name as written', () => {
    const v = voice();
    expect(v.prose('hide the layer_overlay_5 track first')).toBe('hide the Overlay 2 track first');
    expect(v.prose('Montage on V1, letters on T1')).toBe('Montage on V1, letters on T1');
  });

  it('gives an id the project no longer holds a plain word, never the id', () => {
    const shown = voice().notice('Effect layer not found: text__layer_overlay_5_467__text');
    expect(shown).toBe('Effect layer not found: a text overlay');
  });

  it('removes an evidence handle and the brackets it sat in', () => {
    expect(voice().prose('The transcript [ev_3] shows a pause at 4s.')).toBe(
      'The transcript shows a pause at 4s.',
    );
  });
});

describe('editor voice — what it must never touch', () => {
  it('leaves ordinary editing prose byte-identical', () => {
    const text =
      'I tightened the pauses, punched in on the key line at 12.4s and let the ending breathe. ' +
      'The mix sits at −14 LUFS with a true peak of −1.5 dBTP.';
    const v = voice();
    expect(v.prose(text)).toBe(text);
    expect(v.notice(text)).toBe(text);
  });

  it('leaves file names alone, with underscores, hyphens or spaces in them', () => {
    const v = voice();
    for (const name of [
      'raw_x59_first_flight_broll.mp4',
      'my-clip_final_v2.mov',
      'My file_name here.mp4',
      'AI_Musics_Exploration_-_Shadows_of_Destiny.ogx',
    ]) {
      expect(v.notice(`Trimmed clip ${name} · 0s–3.2s`)).toBe(`Trimmed clip ${name} · 0s–3.2s`);
    }
  });

  it('leaves names people write in camel case', () => {
    const text = 'Shot on an iPhone, cut for YouTube and TikTok at 48 kHz.';
    expect(voice().notice(text)).toBe(text);
  });

  it('does not treat a one-word tool name as a tool in prose', () => {
    expect(voice().prose('I will transcribe the interview first.')).toBe(
      'I will transcribe the interview first.',
    );
  });

  it('only rewrites unknown identifiers in text the harness wrote', () => {
    const v = voice();
    expect(v.prose('the caption_too_short check')).toBe('the caption_too_short check');
    expect(v.notice('caption_too_short ×2')).toBe('caption too short ×2');
  });

  it('is idempotent', () => {
    const v = voice();
    const once = v.notice('Refused "move_clip": text__T1_600 is on layer_overlay_5 [ev_2].');
    expect(v.notice(once)).toBe(once);
  });
});

describe('editor voice — streaming', () => {
  const feed = (chunks: readonly string[]): string => {
    const stream = voice().stream();
    return chunks.map((chunk) => stream.push(chunk)).join('') + stream.flush();
  };

  it('rewrites an id split across deltas', () => {
    expect(feed(['I moved text__', 'T1_', '600 lower.'])).toBe('I moved “N” lower.');
  });

  it('rewrites a tool name split across deltas', () => {
    expect(feed(['M2 uses refr', 'ame_pan to follow the car.'])).toBe(
      'M2 uses reframe pan to follow the car.',
    );
  });

  it('keeps a file name whose extension arrives in a later delta', () => {
    expect(feed(['Cut from raw_x59_first_flight_broll', '.mp4 at 22s.'])).toBe(
      'Cut from raw_x59_first_flight_broll.mp4 at 22s.',
    );
  });

  it('reproduces ordinary prose exactly, however it is chunked', () => {
    const text = 'The hook lands at 0.4s; the montage starts on the drop.';
    expect(feed(text.split(/(?<=\s)/))).toBe(text);
    expect(feed([...text])).toBe(text);
  });
});

describe('editor voice — events', () => {
  const emit = createTurnEmitter({ conversationId: 'c', turnId: 't', now: () => 1 });

  it('projects the text an editor reads and leaves payloads alone', () => {
    const v = voice();
    const warning = v.event(emit.warning('Refused "move_clip": text__T1_600 would overlap.'));
    expect(warning.text).not.toMatch(IDENTIFIER);

    const call = v.event(
      emit.toolCall('call_1', 'set_text_style', 'running', {
        title: 'Restyling the text on text__T1_600',
        argsSummary: 'clipId: "text__T1_600"',
      }),
    );
    expect(call.title).toBe('Restyling the text on “N”');
    // The raw arguments are the debugging surface; the editor is never shown them.
    expect(call.argsSummary).toBe('clipId: "text__T1_600"');
    expect(call.toolName).toBe('set_text_style');

    // A tool result is what the host's cards parse and what an exported run is debugged
    // from, so it leaves untouched; the sidebar projects what it prints from it.
    const raw = emit.toolResult('call_1', {
      summary: 'Adjusted effect text__T1_600',
      result: { clipId: 'text__T1_600' },
    });
    expect(v.event(raw)).toBe(raw);
    expect(v.notice(raw.summary ?? '')).toBe('Adjusted effect “N”');
  });

  it('projects plan labels, chip labels and questions', () => {
    const v = voice();
    const plan = v.event(
      emit.plan([
        { id: 'plan-item-1', label: 'Restyle text__T1_600 with set_text_style', status: 'pending' },
      ]),
    );
    expect(plan.steps[0]?.label).toBe('Restyle “N” with set text style');

    const action = v.event(
      emit.timelineAction('Adjusted effect', '', [
        { kind: 'clip', id: 'text__T1_600', label: 'text__T1_600' },
      ]),
    );
    expect(action.refs?.[0]).toEqual({ kind: 'clip', id: 'text__T1_600', label: '“N”' });

    const ask = v.event(
      emit.ask('call_2', 'Keep text__T1_600 or remove it?', [{ label: 'Keep text__T1_600' }]),
    );
    expect(ask.question).toBe('Keep “N” or remove it?');
    expect(ask.options?.[0]?.label).toBe('Keep “N”');
  });

  it('returns the same event object when nothing needed projecting', () => {
    const event = emit.notification('Stopped by the editor.');
    expect(voice().event(event)).toBe(event);
  });

  it('learns the names of clips a later edit adds', () => {
    const v = createEditorVoice({ toolNames: TOOL_NAMES });
    expect(v.notice('Moved clip text__T1_600')).toBe('Moved clip a text overlay');
    v.observe(project());
    expect(v.notice('Moved clip text__T1_600')).toBe('Moved clip “N”');
  });
});
