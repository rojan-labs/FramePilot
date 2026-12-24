/**
 * Caption tools — the family that most clearly is not a kind.
 *
 * Captions span read and mutate: you read the style catalog, you read back
 * whether the caption track still matches the edit, and you mutate cues and
 * styling. Grouped by kind, those six tools sat in two arrays hundreds of lines
 * apart, which is exactly the drift this split exists to stop — a caption rule
 * changed in one place and missed in the other reads to a user as a bug in
 * captions, not as a bug in "the mutate array".
 *
 * The cue-length ceilings, the style assertion, and the keyword grounding move
 * with the tools, because each has exactly one caller family and a shared-looking
 * constant with one caller is how the next person learns the wrong thing.
 */
import { z } from 'zod/v4';
import {
  CaptionStyleSchema,
  type CaptionStyle,
  type Clip,
  type Project,
  type Track,
} from '@framepilot/timeline-schema';
import { CAPTION_FONT_CATALOG, getCaptionFont } from '@framepilot/timeline-schema/caption-fonts';
import {
  CAPTION_TEMPLATE_CATALOG,
  getCaptionTemplate,
} from '@framepilot/timeline-schema/caption-templates';
import {
  buildTimelineMap,
  captionSegmentConfig,
  createLaneAllocator,
  deriveCaptionCues,
  keepTogetherReach,
  mapTranscript,
  speechAssetIdsFor,
  type CaptionSegmentPresetName,
  MAX_CAPTION_CUE_WORDS,
} from '@framepilot/editor-core';
import type { ToolSpec } from '../tool-registry.js';
import { DEFAULT_CAPTION_TOLERANCE_SECONDS, verifyCaptions } from '../verify.js';
import { analysisTool, mutateTool, readTool } from './tool-factories.js';
import { ALREADY_LOOKS_THAT_WAY, NothingToChangeError, ToolRefusalError } from '../tool-refusal.js';
import {
  CAPTION_STYLE_UNITS,
  MIN_CAPTION_CUE_SECONDS,
  captionEmViolations,
  captionUnitsRefusal,
  containsRun,
  keepGroundedKeywords,
  normalizeCaptionWord,
} from '../caption-style-facts.js';
import { blankEntriesToUndefined, filterString, id, numeric, seconds } from './tool-args.js';
import { unheardSpeechNote } from '../unheard-speech.js';

/**
 * Whether a caption look is the one already stored. Both sides go through the schema, which
 * writes fields in one order, so a look sent with its fields shuffled is still the same look.
 */
function isSameLook(wanted: CaptionStyle | null, stored: CaptionStyle | null | undefined): boolean {
  const canonical = (style: CaptionStyle | null | undefined): string =>
    JSON.stringify(style ? CaptionStyleSchema.parse(style) : null);
  return canonical(wanted) === canonical(stored);
}

/**
 * CSS font-weight keywords, in the numeric vocabulary the schema and the font files use.
 *
 * The persisted schema takes 100–900 because a weight is a real font file, not a word;
 * that stays. But the model writes CSS, and CSS spells these as names. Run `137d8fd0`
 * sent `fontWeight: "bold"` and `background: "rgba(0,0,0,0.6)"` in one
 * `set_track_caption_style` call and was refused for both — after which the captions it
 * had just written kept the plain default look for the rest of the run. The golden case
 * `captions-uppercase-bottom` loses a run to the same shape.
 *
 * Translating at the tool boundary is the right place for it: the timeline file keeps one
 * spelling per value, and no migration is involved.
 */
const CSS_FONT_WEIGHTS: Readonly<Record<string, number>> = {
  thin: 100,
  hairline: 100,
  extralight: 200,
  ultralight: 200,
  light: 300,
  normal: 400,
  regular: 400,
  book: 400,
  medium: 500,
  semibold: 600,
  demibold: 600,
  bold: 700,
  extrabold: 800,
  ultrabold: 800,
  black: 900,
  heavy: 900,
};

/**
 * Normalise a model-authored caption style into the persisted vocabulary.
 *
 * Only two rewrites, both of them a spelling difference rather than a change of meaning:
 * a CSS font-weight keyword becomes its number, and a bare colour where a background chip
 * belongs becomes `{ color }` — which is what a caller writing `background: "black"`
 * means, and the only thing it could mean. Anything else is passed through untouched and
 * refused by the schema exactly as before, because anything else is a real mistake.
 */
function normalizeAuthoredCaptionStyle(value: unknown): unknown {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return value;
  const style = { ...(value as Record<string, unknown>) };
  const weight = style.fontWeight;
  if (typeof weight === 'string') {
    const named = CSS_FONT_WEIGHTS[weight.trim().toLowerCase()];
    if (named !== undefined) style.fontWeight = named;
    else if (/^[1-9]00$/.test(weight.trim())) style.fontWeight = Number(weight.trim());
  }
  if (typeof style.background === 'string' && style.background.trim() !== '') {
    style.background = { color: style.background.trim() };
  }
  return style;
}

/**
 * The caption tracks this project actually has, appended to a track-not-found message.
 *
 * A wrong track id is almost always a typo on one the model has already read: run
 * `25e06a6f` asked twice for `captains_main` on a project whose only caption track is
 * `captions_main`, was told to "use get_timeline to list real ids", and lost the turn to
 * the round trip. The ids are in hand right here. Naming them is not a guess — no fuzzy
 * matching, just the fact the message was withholding.
 */
function captionTrackIds(project: Project): string {
  const ids = project.timeline.tracks
    .filter((track) => track.type === 'caption')
    .map((track) => track.id);
  if (ids.length === 0) {
    return ' This project has no caption track yet — add_track with type "caption" creates one.';
  }
  return ` The caption track${ids.length === 1 ? '' : 's'} in this project: ${ids.join(', ')}.`;
}

const MAX_CAPTION_CUE_SECONDS = 10;

function assertKnownCaptionStyle(style: z.infer<typeof CaptionStyleSchema> | null): void {
  if (style === null) return;
  if (style.templateId !== undefined && getCaptionTemplate(style.templateId) === undefined) {
    throw new Error(
      `Unknown caption template "${style.templateId}". Call discover_caption_styles first.`,
    );
  }
  for (const family of [style.fontFamily, style.accent?.fontFamily]) {
    if (family !== undefined && getCaptionFont(family) === undefined) {
      throw new Error(
        `Caption font "${family}" is not bundled. Call discover_caption_styles for fonts that render identically in preview and export.`,
      );
    }
  }
}

/**
 * Refuse a style whose chip or shadow numbers are in the wrong unit. The schema cannot
 * bound them without a migration; the tool boundary can, and it is where the model
 * reads the answer.
 */
function assertCaptionStyleUnits(
  style: z.infer<typeof CaptionStyleSchema> | null,
  resolution: { readonly width: number; readonly height: number },
): void {
  if (style === null) return;
  const violations = captionEmViolations(style, resolution);
  if (violations.length === 0) return;
  throw new ToolRefusalError(captionUnitsRefusal(violations, resolution), {
    refusalCause: 'caption_style_units',
  });
}

/**
 * The catalog templates a query and an optional category select. Split out so a zero
 * result can be re-asked without the category.
 */
function matchCaptionTemplates(
  query: string | undefined,
  category: string | undefined,
): readonly (typeof CAPTION_TEMPLATE_CATALOG)[number][] {
  let templates = CAPTION_TEMPLATE_CATALOG.filter(
    (template) => category === undefined || template.category === category,
  );
  if (query !== undefined) {
    templates = templates.filter((template) =>
      [
        template.id,
        template.label,
        template.category,
        /* v8 ignore next 2 -- every catalog template sets both fields; `?? ''` only satisfies the schema's optional typing */
        template.style.fontFamily ?? '',
        template.style.display ?? '',
      ].some((value) => value.toLocaleLowerCase().includes(query)),
    );
  }
  return templates;
}

/** Split a keyword into the bare tokens it must match consecutively. */
const keywordTokens = (keyword: string): string[] =>
  keyword
    .split(/\s+/)
    .map(normalizeCaptionWord)
    .filter((token) => token !== '');

/**
 * Ground each requested emphasis keyword against what is actually spoken.
 *
 * A keyword may be a PHRASE. The renderers accent the whole run of consecutive
 * words that speaks one (see `accentRunIndices` / `_accent_indices`), so this
 * check has to ground it the same way: as a consecutive token sequence over the
 * spoken word ORDER, not as a lookup in a bag of single words. Grounding against
 * a bag is what rejected "stop scrolling" — a phrase the editor plainly says —
 * and sent the model into a retry loop against a rule it could not satisfy.
 */
function groundedCaptionKeywords(
  track: Track,
  project: Project,
  requested: readonly string[],
): string[] {
  // Every ordered run of spoken words a phrase could match: each caption cue's
  // own words and text, plus the project transcript. Kept as separate sequences
  // so a phrase can never match across the seam between two of them.
  const sequences: string[][] = [];
  for (const clip of track.clips) {
    const cue = clip.captionCue;
    if (cue === undefined) continue;
    sequences.push(cue.words.map((word) => word.word));
    sequences.push(cue.text.split(/\s+/));
  }
  sequences.push(project.transcript.map((word) => word.word));

  const bared = sequences.map((sequence) => sequence.map(normalizeCaptionWord));

  return requested.map((keyword) => {
    const phrase = keywordTokens(keyword);
    const found = phrase.length > 0 && bared.some((tokens) => containsRun(tokens, phrase));
    if (!found) {
      throw new Error(
        `Emphasis keyword "${keyword}" is not present in the caption text or transcript. Read get_mapped_transcript and choose exact spoken words — a multi-word keyword must be spoken as consecutive words.`,
      );
    }
    // Store the bare token sequence: it is exactly what both renderers compare
    // against, so what is persisted cannot drift from what is highlighted.
    return phrase.join(' ');
  });
}

/**
 * What `caption_the_edit`'s `keepTogether` could not do, for the call's result line, or `''`.
 *
 * The segmenter drops a one-word phrase and a phrase never spoken as consecutive words inside
 * one run of speech, silently (`captionSegmentConfig`), so a call whose phrase matched nothing
 * got back exactly the cues it had — and a run that re-sent it heard only that the call changed
 * nothing. Naming the phrases is what tells it the wording, not the segmenter, is the problem.
 *
 * @param toolName - The call that produced the operations; only `caption_the_edit` answers.
 * @param project - The project the cues were derived from (or the applied one: caption
 *   operations do not change which words play where).
 * @param rawArgs - The call's arguments as the model sent them.
 */
export function keepTogetherNote(toolName: string, project: Project, rawArgs: unknown): string {
  if (toolName !== 'caption_the_edit') return '';
  const requested = (rawArgs as { keepTogether?: unknown } | null)?.keepTogether;
  if (!Array.isArray(requested)) return '';
  const phrases = requested.filter(
    (phrase): phrase is string => typeof phrase === 'string' && phrase.trim() !== '',
  );
  if (phrases.length === 0) return '';
  const mapped = mapTranscript(
    buildTimelineMap(project.timeline),
    project.transcript,
    speechAssetIdsFor(project.assets, project.transcript),
  );
  const { unmatched, singleWords } = keepTogetherReach(
    phrases,
    mapped.runs.map((run) => run.words),
  );
  const quoted = (list: readonly string[]): string => list.map((p) => JSON.stringify(p)).join(', ');
  const parts: string[] = [];
  if (unmatched.length > 0) {
    parts.push(
      `keepTogether did nothing for ${quoted(unmatched)}: ${unmatched.length === 1 ? 'it is' : 'they are'} ` +
        'not spoken as consecutive words anywhere in the edit (or a cut falls inside), so no ' +
        'cue break was protected. Copy the exact spoken wording from get_mapped_transcript.',
    );
  }
  if (singleWords.length > 0) {
    parts.push(
      `${quoted(singleWords)} ${singleWords.length === 1 ? 'is a single word' : 'are single words'}, ` +
        'which no cue break can split, so keepTogether has nothing to keep.',
    );
  }
  return parts.length === 0 ? '' : ` — ${parts.join(' ')}`;
}

/**
 * The exact-span delete op for one clip. Clips on a track can never overlap, so a
 * range covering exactly [clip.start, clip.end) removes that clip and nothing
 * else — the id-addressed delete the model cannot fat-finger with hand-computed
 * times. Throws (model-facing message) when the id is unknown: there is no range
 * to build, and the error steers the model to a listing read.
 */
const discoverCaptionStylesSchema = z
  .object({
    // Blank means "no search", not a rejected call: a model that fills the optional
    // field with "" was asking to browse the whole catalog (see `blankToUndefined`).
    query: filterString(),
    category: z
      .enum([
        'one-word',
        'phrase',
        'karaoke',
        'build',
        'boxed',
        'editorial',
        'aesthetic',
        'cinematic',
      ])
      .optional(),
    // Capped at the catalog size, not below it. The old ceiling of 45 against a
    // 51-template catalog meant NO call could return the whole thing, and the default of
    // 20 hid the rest — a run that needed the template already applied to the project
    // (`headline`, past the cut) could not name it or pick a deliberate alternative, and
    // `set_track_caption_style` rejects an id that never appeared in a result.
    limit: numeric(z.number().int().positive().max(CAPTION_TEMPLATE_CATALOG.length)).optional(),
  })
  .strict();

const captionKeywordsSchema = z
  .array(z.string().trim().min(1))
  .min(1)
  .max(12)
  .superRefine((keywords, issue) => {
    const normalized = keywords.map(normalizeCaptionWord);
    if (normalized.some((keyword) => keyword === '')) {
      issue.addIssue({ code: 'custom', message: 'Keywords must contain a letter or number.' });
    }
    if (new Set(normalized).size !== normalized.length) {
      issue.addIssue({ code: 'custom', message: 'Keywords must be unique.' });
    }
  });

/** Most phrases one `caption_the_edit` call may ask to keep whole — the emphasis cap, with room. */
const MAX_KEEP_TOGETHER_PHRASES = 30;
/** Longest phrase `keepTogether` accepts, in words — a short-form cue's own word budget. */
const MAX_KEEP_TOGETHER_WORDS = 6;

/**
 * `caption_the_edit`'s `keepTogether`: phrases the segmenter must not break a cue inside.
 *
 * WHY the tool takes it: the accent renderer matches an emphasis phrase within one cue,
 * and a real run's "stop scrolling" and "billion dollar" were each split across two cues,
 * so `auto_emphasize_captions` could not accent them and the agent looped hand-merging
 * cues. The model knows which phrases it is about to emphasise; the segmenter does not.
 * Capped at a cue's word budget, since a longer phrase could never sit on one cue anyway.
 * Blank entries are dropped rather than refused (see `blankEntriesToUndefined`).
 */
const keepTogetherSchema = z.preprocess(
  blankEntriesToUndefined,
  z
    .array(
      z
        .string()
        .refine(
          (phrase) => phrase.split(/\s+/).filter(Boolean).length <= MAX_KEEP_TOGETHER_WORDS,
          `Each keepTogether phrase is at most ${String(MAX_KEEP_TOGETHER_WORDS)} words.`,
        ),
    )
    .max(MAX_KEEP_TOGETHER_PHRASES)
    .optional(),
);

const autoEmphasizeCaptionsSchema = z
  .object({
    trackId: z.string(),
    keywords: captionKeywordsSchema,
    color: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?$/)
      .optional(),
    fontScale: numeric(z.number().min(1).max(3)).optional(),
  })
  .strict();

/**
 * `recall_evidence` arguments. `evidenceId` is the handle the action log shows next to a
 * read ("[ev_3]"); `query` narrows a large payload to the lines that mention it, so a
 * long transcript can be re-opened around a phrase instead of wholesale.
 */

/** The most cues one legibility check samples: each is two composited frames. */
const MAX_LEGIBILITY_SAMPLES = 8;

const CheckCaptionLegibilityArgsSchema = z
  .object({
    /** Timeline seconds to check; omit to sample cues spread over the edit. */
    times: z.array(seconds).min(1).max(MAX_LEGIBILITY_SAMPLES).optional(),
    samples: numeric(z.number().int().min(1).max(MAX_LEGIBILITY_SAMPLES)).optional(),
  })
  .strict();

export const CAPTION_TOOLS: readonly ToolSpec[] = [
  analysisTool(
    {
      name: 'check_caption_legibility',
      description:
        'Measure whether the captions read against the footage they are burned ' +
        'over: for cues spread across the edit (or at the times you give), the ' +
        'contrast of the letters against what immediately surrounds them — outline, ' +
        'box, shadow or bare picture — in the delivered frame. Under 3:1 does not ' +
        'read at a glance. It also lays out every cue as the export draws it and ' +
        'reports how many rows each wraps to and any wider than the frame: the ' +
        'check for a "no more than two lines" request. Run it after styling ' +
        'captions and again after a fix; takes up to a minute. Measures; never ' +
        'edits.',
      capabilities: ['captions'],
      hostUiOnly: true,
    },
    CheckCaptionLegibilityArgsSchema,
  ),
  readTool(
    {
      name: 'verify_captions',
      description:
        'Check the caption track against the edited timeline and report what is ' +
        'wrong: cues outside the sequence, over deleted speech or a gap, out of ' +
        'sync with the mapped word timings, holding words a later edit replaced, or ' +
        'bridging a break in the speech (two stretches never spoken in one breath), ' +
        'and speech left with no caption. A cue over several picture cuts is fine; ' +
        'only a break in the audio is reported. Returns { ok, cueCount, issues[] }. ' +
        'Every caption result already carries this check as "verified: …", so call ' +
        'it only after other edits have moved the speech. Repair what it reports by ' +
        're-running caption_the_edit, not by deleting and re-adding cues one at a ' +
        'time. It also checks what can be computed about the look: a box or blur ' +
        'whose numbers are in the wrong unit (caption_chip_oversize), a shadow ' +
        'offset or letter spacing out of range (caption_style_out_of_range) and a ' +
        'cue too short to read (caption_too_short). Whether a cue reads against the ' +
        'footage is check_caption_legibility; whether it is clipped by the frame ' +
        'edge or sits on a face is a look with get_frame.',
      capabilities: ['captions'],
    },
    z.object({ toleranceSeconds: seconds.optional() }).strict(),
    (a, ctx) =>
      verifyCaptions(ctx.project, a.toleranceSeconds ?? DEFAULT_CAPTION_TOLERANCE_SECONDS),
  ),
  readTool(
    {
      name: 'discover_caption_styles',
      description:
        'Browse the caption design system before styling: the bundled fonts (with ' +
        'weight ranges) and the caption templates, filtered by category or by a ' +
        'search over label, category and font. Use only the font families and ' +
        'template ids it returns, so preview and export match.',
      capabilities: ['inspect', 'captions'],
    },
    discoverCaptionStylesSchema,
    (a) => {
      const query = a.query?.toLocaleLowerCase();
      const strict = matchCaptionTemplates(query, a.category);
      // Zero matches under a category filter is nearly always the RIGHT id in the WRONG
      // category. Run `df81d58e` asked for "tag" in `phrase` and "negative" in `boxed`
      // (they are `boxed` and `aesthetic`), got `matched: 0` twice with no hint, and fell
      // back to a template with no chip at all. Drop the filter and say so.
      const nearMisses =
        strict.length === 0 && query !== undefined && a.category !== undefined
          ? matchCaptionTemplates(query, undefined)
          : [];
      const templates = strict.length > 0 ? strict : nearMisses;
      // Default to the whole matching set: the ids ARE the deliverable, the digest
      // renders them grouped by category (a few compact lines), and the full payload
      // stays retrievable by handle. A partial catalog by default is what made the
      // model reason about templates it had never been shown.
      const limited = templates.slice(0, a.limit ?? CAPTION_TEMPLATE_CATALOG.length);
      const note =
        nearMisses.length > 0
          ? `No template matches "${a.query ?? ''}" in category "${a.category ?? ''}"; ` +
            `the ${String(nearMisses.length)} below match it in their own category — use those ids.`
          : undefined;
      return {
        matched: strict.length,
        returned: limited.length,
        ...(note !== undefined ? { note } : {}),
        // The scale a caller overriding `background`/`shadow` has to match. Two models in
        // a row guessed pixels because this payload showed no number at all.
        units: CAPTION_STYLE_UNITS,
        // Which writing systems each family can draw, measured from its files. Neither
        // renderer substitutes another face per glyph in the export, so a Devanagari word in
        // a Latin-only accent font draws as boxes (desktop run `001be135`, five restyles).
        fonts: CAPTION_FONT_CATALOG.map(({ family, category, minWeight, maxWeight, scripts }) => ({
          family,
          category,
          minWeight,
          maxWeight,
          scripts,
        })),
        templates: limited.map((template) => ({
          templateId: template.id,
          label: template.label,
          category: template.category,
          suggestedWordsPerLine: template.suggestedWordsPerLine,
          fontFamily: template.style.fontFamily,
          display: template.style.display,
          ...(template.style.fontScale !== undefined
            ? { fontScale: template.style.fontScale }
            : {}),
          ...(template.style.textColor !== undefined
            ? { textColor: template.style.textColor }
            : {}),
          ...(template.style.background !== undefined
            ? { background: template.style.background }
            : {}),
          ...(template.style.shadow !== undefined ? { shadow: template.style.shadow } : {}),
          ...(template.style.textOpacity !== undefined
            ? { textOpacity: template.style.textOpacity }
            : {}),
        })),
        compositionFields: [
          'fontFamily',
          'fontWeight',
          'fontStyle',
          'fontScale',
          'textColor',
          'textOpacity',
          'outlineColor',
          'outlineWidth',
          'xPercent',
          'yPercent',
          'rotation',
          'maxWidthPercent',
          'textAlign',
          'lineHeight',
          'safeArea',
          'letterSpacing',
          'background',
          'shadow',
          'animation',
          'accent',
        ],
      };
    },
  ),
  mutateTool(
    {
      name: 'caption_the_edit',
      description:
        'Caption the whole edit in one call: reads the mapped transcript, segments ' +
        'the speech that remains into readable phrase cues at linguistic breaks, ' +
        'and writes every cue on the track, replacing the cues already there. Use ' +
        'it for "add captions", and to repair captions verify_captions reports as ' +
        'stale or out of sync after a cut: re-running it re-derives every cue from ' +
        'the current timeline, locally and free. Words in deleted footage are ' +
        'dropped and no cue can span a cut, so it cannot make the errors ' +
        'hand-placed cues do. preset sets the register: short-form (default, punchy ' +
        '1–2 lines), subtitle (longer reading lines), one-word (one word per cue, ' +
        'for the one-word templates). keepTogether lists phrases that must stay on ' +
        'one cue — pass the words you are going to emphasise so the accent can land ' +
        'on them. Then style the track with set_track_caption_style and emphasise ' +
        'with auto_emphasize_captions. Needs a transcript: run transcribe first.',
      capabilities: ['edit', 'captions'],
      // Not mirrored into the Python sidecar registry. Where a caption cue breaks
      // is a linguistic decision and `segmentCaptions` is deliberately its single
      // authority (ADR 0071); a Python re-implementation would disagree with it
      // word by word, which is the drift the caption parity contract exists to
      // prevent. Registering a spec the sidecar dispatcher could never honour is,
      // per that parity test, the inverse of the gap it closes — so the flag that
      // means "resolved outside the sidecar" is the honest one.
      //
      // This tool is NOT UI-dependent, though, so MCP still serves it — see
      // `UI_INDEPENDENT_HOST_TOOLS` in packages/mcp-server.
      hostUiOnly: true,
      // One `delete_range` per existing cue, two operations per new one — and the cue
      // count is a fact about the transcript, not something the model chose. See
      // `ToolSpec.derivedFanOut`.
      derivedFanOut: true,
    },
    z
      .object({
        trackId: z.string(),
        preset: z.enum(['short-form', 'subtitle', 'one-word']).optional(),
        maxWordsPerCue: numeric(z.number().int().min(1).max(MAX_CAPTION_CUE_WORDS)).optional(),
        keepTogether: keepTogetherSchema,
      })
      .strict(),
    (a, ctx) => {
      const track = ctx.project.timeline.tracks.find((candidate) => candidate.id === a.trackId);
      if (track === undefined) {
        throw new Error(`Unknown track "${a.trackId}".${captionTrackIds(ctx.project)}`);
      }
      if (track.type !== 'caption') {
        throw new Error(
          `Track "${a.trackId}" is not a caption track.${captionTrackIds(ctx.project)}`,
        );
      }
      if (ctx.project.transcript.length === 0) {
        throw new ToolRefusalError(
          'This project has no transcript yet, so there is no speech to caption. Run transcribe first.',
        );
      }

      const config = captionSegmentConfig((a.preset ?? 'short-form') as CaptionSegmentPresetName, {
        ...(a.maxWordsPerCue === undefined ? {} : { maxWordsPerCue: a.maxWordsPerCue }),
        ...(a.keepTogether === undefined ? {} : { keepTogether: a.keepTogether }),
      });
      const map = buildTimelineMap(ctx.project.timeline);
      const cues = deriveCaptionCues(
        map,
        ctx.project.transcript,
        config,
        ctx.project.fps,
        // This path holds the whole project, so it can say which assets an unattributed
        // word could have come from — and on a project with b-roll or a music bed, an
        // unattributed word matching ANY asset times cues through footage that was never
        // speaking. `speechAssetIdsFor` returns undefined when it cannot narrow, so a
        // single-asset project behaves exactly as before.
        speechAssetIdsFor(ctx.project.assets, ctx.project.transcript),
      );
      if (cues.length === 0) {
        // When the words survive the cuts but every clip carrying them is silenced, "no speech
        // survives" is false and sends the run looking at the cuts. Say what is true: whose
        // speech is muted, and which audible asset has no transcript (`unheard-speech.ts`).
        // Refused even over an existing caption track: replacing its cues with nothing because
        // the speech is muted would wipe captions an editor may have meant to keep.
        const unheard = unheardSpeechNote(ctx.project, map);
        if (unheard !== '') throw new ToolRefusalError(unheard);
        if (track.clips.length === 0) {
          throw new ToolRefusalError(
            'No speech survives on the timeline to caption. Check the transcript covers the footage that is still in the edit.',
          );
        }
      }

      // Clear first, in the same patch, so one undo restores the previous
      // captions. Back-to-front so each delete_range names a range that is still
      // present in the timeline the validator replays against.
      const clears = [...track.clips]
        .sort((left, right) => right.start - left.start)
        .map((clip) => ({
          type: 'delete_range' as const,
          trackId: a.trackId,
          start: clip.start,
          end: clip.end,
        }));

      // Ids embed the cue start in ms: stable across re-runs of the same transcript,
      // and unique within one because `deriveCaptionCues` returns a non-overlapping
      // cue timeline. This set is the belt to that braces. A duplicate id makes
      // `add_caption_layer` throw, and because a caption patch is one operation per
      // cue, ONE collision discards every cue in the call — run `137d8fd0` lost nine
      // consecutive captioning attempts and ~3,100 proposed changes to a single
      // repeated id. A cue that is genuinely un-nameable is worth losing on its own;
      // the other two hundred are not.
      const seenIds = new Set<string>();
      return [
        ...clears,
        ...cues.flatMap((cue) => {
          const clipId = `caption_${a.trackId}_${Math.round(cue.start * 1000)}`;
          if (seenIds.has(clipId)) return [];
          seenIds.add(clipId);
          return [
            {
              type: 'add_caption_layer' as const,
              trackId: a.trackId,
              start: cue.start,
              end: cue.end,
              clipId,
            },
            {
              type: 'set_caption_cue' as const,
              clipId,
              captionCue: {
                text: cue.text,
                words: [...cue.words],
                derivedFromRevision: cue.revision,
                source: {
                  assetId: cue.assetId,
                  clipId: cue.clipId,
                  start: cue.sourceStart,
                  end: cue.sourceEnd,
                },
              },
            },
          ];
        }),
      ];
    },
  ),
  mutateTool(
    {
      name: 'add_caption_layer',
      description:
        'Add one short caption cue on a track over a timeline range (start/end ' +
        'seconds), to patch a specific gap by hand. To caption a recording use ' +
        'caption_the_edit, which segments and writes every cue in one call. Read ' +
        'get_mapped_transcript first; a range longer than one readable phrase (3–7 ' +
        'words, never more than 14) is rejected. If the track is busy over that ' +
        'range the cue goes on another free caption track, or a new one carrying ' +
        'the same style. Style the finished set per track, not per cue.',
    },
    z.object({ trackId: z.string(), start: seconds, end: seconds }).strict(),
    (a, ctx) => {
      const duration = a.end - a.start;
      // Same narrowing as `caption_the_edit` below: this decides which clip a hand-placed
      // cue belongs to, and attributing it to b-roll is the same fabrication.
      const mapped = mapTranscript(
        buildTimelineMap(ctx.project.timeline),
        ctx.project.transcript,
        speechAssetIdsFor(ctx.project.assets, ctx.project.transcript),
      );
      const mappedWords = mapped.words.filter((word) => word.start < a.end && word.end > a.start);
      if (duration < MIN_CAPTION_CUE_SECONDS - 1e-9) {
        // Run `df81d58e` placed a 0.10 s cue, deleted it, and placed it again — three
        // frames nobody could read, and three turns spent on them.
        throw new ToolRefusalError(
          `add_caption_layer creates one readable cue, but ${String(a.start)}s–${String(a.end)}s is ${String(+duration.toFixed(3))}s — about ${String(Math.max(1, Math.round(duration * ctx.project.fps)))} frame(s), below the ${String(MIN_CAPTION_CUE_SECONDS)}s floor of every preset. Widen the range to the whole phrase, or leave the word to the neighbouring cue.`,
          { refusalCause: 'caption_cue_too_short' },
        );
      }
      if (duration > MAX_CAPTION_CUE_SECONDS || mappedWords.length > MAX_CAPTION_CUE_WORDS) {
        throw new ToolRefusalError(
          `add_caption_layer creates one readable cue, but ${a.start}s–${a.end}s spans ${+duration.toFixed(3)}s and ${mappedWords.length} mapped words. To caption a stretch this long call caption_the_edit, which segments the whole edit in one call; to place this cue by hand, split it into separate 3–7 word phrases.`,
        );
      }
      const clipIds = new Set(mappedWords.map((word) => word.clipId));
      if (clipIds.size > 1) {
        throw new ToolRefusalError(
          `add_caption_layer cannot cross an edit boundary (${a.start}s–${a.end}s contains words from ${clipIds.size} clips). Split the cue at the cut, or call caption_the_edit, which never places a cue across one.`,
        );
      }

      // Cues are clips, so they cannot overlap on one lane either. A cue that
      // collides used to take the patch down with the validator's overlap error;
      // it now lands on another caption lane, or a new one, in the same patch.
      //
      // A relocated cue must keep the project's caption LOOK. Style resolves
      // clip override → track default → catalog, so a cue moved to a fresh lane
      // would silently render in the catalog default while every other cue on the
      // original lane kept the project style — one odd-looking caption, and a
      // later `set_track_caption_style` reaching only one of the two lanes. The
      // source lane's default is copied onto any lane this opens.
      const timeline = ctx.project.timeline;
      const sourceTrack = timeline.tracks.find((t) => t.id === a.trackId);
      const placed = createLaneAllocator(timeline).allocate(a.trackId, a.start, a.end);
      // Whenever the cue MOVED, not only when a lane was created. An existing free
      // caption lane can carry a different style (or none), which would render this
      // one cue in a different look — exactly the "one odd-looking caption" this
      // guard exists to prevent, and what the tool description promises against.
      const relocated = placed.trackId !== a.trackId;
      const inheritedStyle =
        relocated && sourceTrack?.captionStyle !== undefined
          ? [
              {
                type: 'set_track_caption_style' as const,
                trackId: placed.trackId,
                captionStyle: sourceTrack.captionStyle,
              },
            ]
          : [];
      const clipId = id('caption', placed.trackId, a.start);
      const first = mappedWords[0];
      const last = mappedWords[mappedWords.length - 1];
      return [
        ...placed.setupOps,
        ...inheritedStyle,
        {
          type: 'add_caption_layer' as const,
          trackId: placed.trackId,
          start: a.start,
          end: a.end,
          clipId,
        },
        {
          type: 'set_caption_cue' as const,
          clipId,
          captionCue: {
            text: mappedWords.map((word) => word.word).join(' '),
            words: mappedWords.map(({ word, start, end }) => ({ word, start, end })),
            derivedFromRevision: mapped.revision,
            ...(first !== undefined && last !== undefined
              ? {
                  source: {
                    assetId: first.assetId,
                    clipId: first.clipId,
                    start: first.sourceStart,
                    end: last.sourceEnd,
                  },
                }
              : {}),
          },
        },
      ];
    },
  ),
  mutateTool(
    {
      name: 'set_track_caption_style',
      description:
        'Set the shared caption design for one caption track — what the Captions ' +
        'panel controls. Call discover_caption_styles first: a template or font it ' +
        'did not return is rejected. Covers font weight, style and scale; colours ' +
        'and outline; xPercent/yPercent placement, rotation, maximum width, ' +
        'alignment, line height and safe area; spacing; a background box with ' +
        'padding; shadow; animation; accent behaviour; see-through letters ' +
        '(textOpacity 0–1; the outline and shadow stay solid outside them); and a ' +
        'frosted-glass box (background.blur, a low-alpha tint, a ' +
        'borderColor/borderWidth rim). background.paddingX/paddingY/radius, ' +
        'shadow.blur, shadow.offsetX/offsetY and letterSpacing are fractions of the ' +
        'font size (em), never pixels. An accent in keywords mode with no keywords ' +
        'keeps the keywords the track already has. A cue\'s own set_caption_style ' +
        'still wins. captionStyle: null clears the track default.',
      capabilities: ['edit', 'captions'],
    },
    z
      .object({
        trackId: z.string(),
        captionStyle: z.preprocess(normalizeAuthoredCaptionStyle, CaptionStyleSchema).nullable(),
      })
      .strict(),
    (a, ctx) => {
      assertKnownCaptionStyle(a.captionStyle);
      assertCaptionStyleUnits(a.captionStyle, ctx.project.resolution);
      const track = ctx.project.timeline.tracks.find((candidate) => candidate.id === a.trackId);
      const captionStyle = keepGroundedKeywords(a.captionStyle, track?.captionStyle?.accent);
      if (track !== undefined && isSameLook(captionStyle, track.captionStyle)) {
        throw new NothingToChangeError(
          captionStyle === null
            ? `The captions on ${a.trackId} have no shared look to clear, so nothing changed — it is done.`
            : `The captions on ${a.trackId} already have that look, so nothing changed — it is ` +
                'done. Restyle them only with a value different from what they have.',
          ALREADY_LOOKS_THAT_WAY,
        );
      }
      return [{ type: 'set_track_caption_style', trackId: a.trackId, captionStyle }];
    },
  ),
  mutateTool(
    {
      name: 'auto_emphasize_captions',
      description:
        'Emphasise the words that matter on a caption track, in one edit. Read ' +
        'get_mapped_transcript, weigh meaning, emotion, contrast, numbers, delivery ' +
        'and payoff, then pass 1–12 keywords exactly as spoken — few, not many. A ' +
        'keyword may be a phrase ("stop scrolling"), spoken as consecutive words, ' +
        'which emphasises the whole run. Every keyword is checked against the ' +
        'captions and transcript, and invented text is rejected. The track\'s ' +
        'styling is kept; change the design with set_track_caption_style.',
      capabilities: ['edit', 'captions', 'ai'],
    },
    autoEmphasizeCaptionsSchema,
    (a, ctx) => {
      const track = ctx.project.timeline.tracks.find((candidate) => candidate.id === a.trackId);
      if (track === undefined) {
        throw new Error(`Unknown track "${a.trackId}".${captionTrackIds(ctx.project)}`);
      }
      if (track.type !== 'caption') {
        throw new Error(
          `Track "${a.trackId}" is not a caption track.${captionTrackIds(ctx.project)}`,
        );
      }
      const keywords = groundedCaptionKeywords(track, ctx.project, a.keywords);
      const captionStyle = {
        ...(track.captionStyle ?? {}),
        accent: {
          ...(track.captionStyle?.accent ?? {}),
          mode: 'keywords' as const,
          keywords,
          color: a.color ?? track.captionStyle?.accent?.color ?? '#ffd60a',
          fontScale: a.fontScale ?? track.captionStyle?.accent?.fontScale ?? 1.18,
        },
      };
      return [{ type: 'set_track_caption_style', trackId: a.trackId, captionStyle }];
    },
  ),
  mutateTool(
    {
      name: 'set_caption_style',
      description:
        'Override one caption cue, after the track-wide design is set. captionStyle ' +
        'takes the same fields as set_track_caption_style, and any field you send ' +
        'overrides the template. Prefer captionStyle: { templateId } naming a ' +
        'template from discover_caption_styles; unbundled fonts and unknown ' +
        'templates are rejected. captionStyle: null clears the cue\'s own styling.',
      capabilities: ['edit', 'captions'],
    },
    z.object({ clipId: z.string(), captionStyle: CaptionStyleSchema.nullable() }).strict(),
    (a, ctx) => {
      assertKnownCaptionStyle(a.captionStyle);
      assertCaptionStyleUnits(a.captionStyle, ctx.project.resolution);
      // The keywords this cue accents now: its own override's, else its track's.
      let current: CaptionStyle['accent'] | undefined;
      let cue: Clip | undefined;
      for (const track of ctx.project.timeline.tracks) {
        const clip = track.clips.find((candidate) => candidate.id === a.clipId);
        if (clip === undefined) continue;
        cue = clip;
        current =
          clip.captionStyle?.accent?.keywords !== undefined
            ? clip.captionStyle.accent
            : track.captionStyle?.accent;
        break;
      }
      const captionStyle = keepGroundedKeywords(a.captionStyle, current);
      if (cue !== undefined && isSameLook(captionStyle, cue.captionStyle)) {
        throw new NothingToChangeError(
          captionStyle === null
            ? `${a.clipId} has no look of its own to clear, so nothing changed — it is done.`
            : `${a.clipId} already has that look, so nothing changed — it is done. Restyle it ` +
                'only with a value different from what it has.',
          ALREADY_LOOKS_THAT_WAY,
        );
      }
      return [{ type: 'set_caption_style', clipId: a.clipId, captionStyle }];
    },
  ),
];
