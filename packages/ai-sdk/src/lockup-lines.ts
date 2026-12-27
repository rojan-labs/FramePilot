/**
 * @framepilot/ai-sdk/lockup-lines — restyling one line of a text overlay, and saying what a
 * restyle did not reach (ADR 0197).
 *
 * A travel run placed "ICELAND / The Highlands on Foot" in a two-line style, asked three times for
 * a white, heavier, opaque title, heard "Restyled" each time, and exported the second line thin and
 * grey: the change had gone to the overlay while that line kept its own look. A change to the
 * whole overlay now reaches every line (`lookOnEveryLine`); this is the other half, one line at a
 * time, and the sentence that names what a line still keeps.
 */
import type { Project } from '@framepilot/timeline-schema';
import { getCaptionFont } from '@framepilot/timeline-schema/caption-fonts';
import {
  hasOwnBox,
  MAX_TEXT_OVERLAY_LINES,
  parseTextOverlayTypography,
  PLAIN_TEXT_OVERLAY_TYPOGRAPHY,
  type TextOverlayLine,
  type TextOverlayTypography,
} from '@framepilot/timeline-schema/text-overlay-styles';
import { placedOverlays } from './font-coverage.js';
import { largestFittingOverlaySizePercent, lockupFitInputs } from './overlay-fit.js';
import { ToolRefusalError } from './tool-refusal.js';

/** `TextOverlayLineSchema`'s largest `scale`. */
const MAX_LINE_SCALE = 8;
/** The renderers' size, weight and padding when a text overlay names none. */
const DEFAULT_SIZE_PERCENT = 8;
const DEFAULT_WEIGHT = 700;
const DEFAULT_PADDING_EM = 0.35;
/** The gap between the lines of one block when no line height is named: a sixth of the size. */
const DEFAULT_LINE_GAP_EM = 1 / 6;
/** Sizes closer than this read as the same size. */
const SIZE_TOLERANCE_PERCENT = 0.05;

/** What a call says about one line, in the overlay params' own names. */
export interface LineChange {
  readonly text?: string | undefined;
  /** Glyph height in percent of the FRAME height, as for a whole overlay. */
  readonly sizePercent?: number | undefined;
  /** Line look fields; `shadow: null` and `background: null` mean none. */
  readonly look: TextOverlayLine;
}

/**
 * `params` with line `line` (1 is the first) changed and every other line as it was. A larger
 * line comes down to what the frame holds by itself, so it never shrinks the lines beside it.
 *
 * @param params - The overlay's params, its style and placement already applied.
 * @param maxBoxPercent - The widest the overlay's box may become.
 * @throws ToolRefusalError when the text has no such line.
 */
export function withLineChange(
  params: Readonly<Record<string, unknown>>,
  line: number,
  change: LineChange,
  resolution: Project['resolution'],
  maxBoxPercent: number,
): Record<string, unknown> {
  const paragraphs = String(params.text ?? '').split('\n');
  if (line > paragraphs.length) {
    throw new ToolRefusalError(
      `There is no line ${String(line)}: the text has ${String(paragraphs.length)}. Pass \`text\` ` +
        'with its lines joined by \\n to add one.',
    );
  }
  if (change.text !== undefined) paragraphs[line - 1] = change.text;
  const text = paragraphs.join('\n');
  // The stored object, not the parsed copy: the parse reorders keys, and a restyle that changes
  // nothing is recognised by comparing the two.
  const typography =
    parseTextOverlayTypography(params.typography) === undefined
      ? PLAIN_TEXT_OVERLAY_TYPOGRAPHY
      : (params.typography as TextOverlayTypography);
  const lines = [
    ...(typography.lines ?? evenLines(paragraphs.length, typography, params.background)),
  ];
  while (lines.length < line) lines.push({});
  const size = typeof params.fontSizePercent === 'number' ? params.fontSizePercent : undefined;
  const own: TextOverlayLine = { ...lines[line - 1], ...change.look };
  const face = getCaptionFont(String(own.fontFamily ?? params.fontFamily));
  const weight = own.fontWeight ?? params.fontWeight;
  if (face !== undefined && typeof weight === 'number') {
    const shipped = Math.min(face.maxWeight, Math.max(face.minWeight, weight));
    if (own.fontWeight !== undefined || shipped !== weight) own.fontWeight = shipped;
  }
  if (change.sizePercent !== undefined) {
    own.scale = scaleOf(change.sizePercent, size ?? DEFAULT_SIZE_PERCENT);
  }
  const next = (): Record<string, unknown> => ({
    ...params,
    text,
    typography: { ...typography, lines: lines.map((l, i) => (i === line - 1 ? own : l)) },
  });
  if (size !== undefined && typeof params.boxWidthPercent === 'number') {
    const box = Math.max(params.boxWidthPercent, maxBoxPercent);
    const drawn = lockupFitInputs({ ...next(), boxWidthPercent: box })?.[
      paragraphs.slice(0, line - 1).filter((p) => p.trim() !== '').length
    ];
    const fits = drawn && largestFittingOverlaySizePercent(drawn, resolution);
    if (fits !== undefined && fits < size * (own.scale ?? 1)) own.scale = scaleOf(fits, size);
  }
  return next();
}

const scaleOf = (sizePercent: number, overlayPercent: number): number =>
  Math.min(MAX_LINE_SCALE, Math.floor((sizePercent / overlayPercent) * 10_000 + 1e-6) / 10_000);

/**
 * Line entries that stack a plain block where it stood. Lines with looks are drawn as boxes, each
 * with its own padding, so without this giving one line a colour would push the lines apart.
 */
function evenLines(
  count: number,
  typography: TextOverlayTypography,
  background: unknown,
): TextOverlayLine[] {
  // A filled box is one plate per line from here on; overlapping plates would cut the letters.
  if (typeof background === 'string' && background.trim() !== '') return [];
  const gap = typography.lineHeight === undefined ? DEFAULT_LINE_GAP_EM : typography.lineHeight - 1;
  const spaceBefore = Math.max(0, gap) - 2 * DEFAULT_PADDING_EM;
  return Array.from({ length: Math.min(count, MAX_TEXT_OVERLAY_LINES) }, (_, index) =>
    index === 0 ? {} : { spaceBefore },
  );
}

/**
 * What the lines of a styled text overlay still keep after `add_text_layer` or `set_text_style`
 * set the same property, read from the APPLIED project; `''` when the call reached everything it
 * named. The model otherwise hears only "Restyled" and reports a look the export does not have.
 */
export function lockupLineNote(toolName: string, applied: Project, rawArgs: unknown): string {
  if (toolName !== 'set_text_style' && toolName !== 'add_text_layer') return '';
  const args = (rawArgs ?? {}) as Record<string, unknown>;
  const clips =
    toolName === 'add_text_layer'
      ? placedOverlays(applied, args)
      : applied.timeline.tracks.flatMap((t) => t.clips).filter((c) => c.id === args.clipId);
  const params = clips[0]?.effects.find((effect) => effect.type === 'text')?.params;
  const lines = parseTextOverlayTypography(params?.typography)?.lines;
  if (params === undefined || lines === undefined) return '';
  const kept = String(params.text ?? '')
    .split('\n')
    .flatMap((paragraph, index) => {
      if (paragraph.trim() === '') return [];
      if (args.line !== undefined && Number(args.line) !== index + 1) return [];
      const facts = keptByLine(params, lines[index] ?? {}, args);
      return facts.length === 0 ? [] : [`line ${String(index + 1)} keeps ${facts.join(' and ')}`];
    });
  if (kept.length === 0) return '';
  const remedy = args.line === undefined ? ' (`line` restyles one alone)' : '';
  return ` — ${kept.join('; ')}${remedy}.`;
}

/** What one line draws that is not what `args` asked for, a few words each. */
function keptByLine(
  params: Readonly<Record<string, unknown>>,
  line: TextOverlayLine,
  args: Readonly<Record<string, unknown>>,
): string[] {
  const facts: string[] = [];
  const family = String(line.fontFamily ?? params.fontFamily ?? 'Inter');
  const overlaySize =
    typeof params.fontSizePercent === 'number' ? params.fontSizePercent : DEFAULT_SIZE_PERCENT;
  const drawnSize = overlaySize * (line.scale ?? 1);
  const asked = args.line === undefined ? overlaySize : Number(args.sizePercent);
  if (args.sizePercent !== undefined && Math.abs(drawnSize - asked) > SIZE_TOLERANCE_PERCENT) {
    facts.push(`its own size, ${String(Number(drawnSize.toFixed(1)))}% high`);
  }
  const weight = line.fontWeight ?? params.fontWeight ?? DEFAULT_WEIGHT;
  if (args.fontWeight !== undefined && Number(args.fontWeight) !== weight) {
    facts.push(`weight ${String(weight)}, the nearest ${family} ships`);
  }
  if (args.fontStyle === 'italic' && getCaptionFont(family)?.italicFile === undefined) {
    facts.push(`upright letters, as ${family} ships no italic`);
  }
  if (args.line === undefined && hasOwnBox(line)) {
    // Set together, letters and box both reach the line, which then has no pair of its own.
    if (args.color !== undefined) facts.push(`${line.color!}, chosen for its own box`);
    if (args.background !== undefined) facts.push(`its own ${line.background!} box`);
  }
  const color = line.color ?? params.color;
  if (args.textOpacity !== undefined && args.color === undefined && isSeeThrough(color)) {
    facts.push(`${String(color)}, itself see-through`);
  }
  return facts;
}

/** Whether a `#rrggbbaa` colour lets the picture through. */
function isSeeThrough(color: unknown): boolean {
  return typeof color === 'string' && /^#[0-9a-f]{8}$/i.test(color) && !/ff$/i.test(color);
}
