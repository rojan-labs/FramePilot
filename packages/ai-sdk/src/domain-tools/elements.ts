/**
 * The `elements` domain's tools (plan/elements EL4a): shapes the agent places and restyles.
 *
 * Both are ordinary mutate tools over the shared editor-core builders, so a shape the agent adds
 * lands exactly where the Shapes tab would put the same shape. The engine draws every shape (ADR
 * 0190); these tools only state params, and refuse, with the validator's own sentence, a shape
 * that would draw nothing.
 *
 * Argument conventions match `add_text_layer`: positions in percent of each frame axis, sizes in
 * percent of the frame height. Colours accept `#rgb`, `#rrggbb[aa]`, the palette's names, or
 * `none`, because those are the words models reach for.
 */
import { z } from 'zod/v4';
import {
  ANIMATION_KINDS,
  TEXT_ENTRANCE_KINDS,
  LOOP_PRESETS,
  buildAddShapeOps,
  planElementAnimation,
  setShapeParamsOp,
  shapeBounds,
  shapeClipParams,
  type AnimationKind,
  type EntranceKind,
  type Operation,
} from '@framepilot/editor-core';
import {
  FEATURED_SHAPE_PRESET_IDS,
  SHAPE_CAPS,
  SHAPE_CATEGORIES,
  SHAPE_ICON_PREFIX,
  SHAPE_PRESETS,
  SHAPE_STROKE_STYLES,
  presetShapeParams,
  resolveShapePresetId,
  searchShapes,
  shapeDescriptor,
  shapeParamsProblem,
  type ShapeDescriptor,
} from '@framepilot/timeline-schema';
import type { ToolSpec } from '../tool-registry.js';
import { ToolRefusalError } from '../tool-refusal.js';
import type { ToolContext } from '../tool-context.js';
import { analysisTool, mutateTool, readTool } from './tool-factories.js';
import {
  STICKER_ID_PATTERN,
  loadStickerCatalog,
  searchStickers,
  type StickerItem,
} from '../providers/elements/sticker-catalog.js';
import { numeric, seconds } from './tool-args.js';

/** The staples the add_shape description names; search_elements finds everything else. */
const FEATURED = SHAPE_PRESETS.filter(({ preset }) =>
  FEATURED_SHAPE_PRESET_IDS.includes(preset.id),
);

/** What `search_elements` says where the host cannot place a sticker; one fixed sentence. */
const NO_STICKERS_HERE =
  'Stickers are copied into the project by the FramePilot desktop app, and this connection ' +
  'cannot place one. Use a shape instead: add_shape takes the callouts and icons listed here.';

/** Colour names models use, mapped to the catalogue palette (plan/elements 03 §1.3). */
const NAMED_COLOURS: Readonly<Record<string, string>> = {
  white: '#FFFFFF',
  black: '#111111',
  yellow: '#FFD400',
  red: '#FF3B30',
  blue: '#0A84FF',
  green: '#34C759',
  orange: '#FF9500',
  purple: '#AF52DE',
  pink: '#FF2D55',
};

/**
 * A colour argument as `ShapeParams` stores it: `#rrggbb[aa]`, or `null` for none.
 *
 * @returns `undefined` when the value is not a colour this accepts (the caller refuses).
 */
export function shapeColour(value: string): string | null | undefined {
  const text = value.trim().toLowerCase();
  if (text === 'none' || text === 'transparent') return null;
  const named = NAMED_COLOURS[text];
  if (named !== undefined) return named;
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(text);
  if (short) return `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`;
  return /^#[0-9a-f]{6}([0-9a-f]{2})?$/.test(text) ? text : undefined;
}

const colourArg = z.string().describe('#rrggbb, #rrggbbaa, a colour name, or none');
const percent = (min: number, max: number) => numeric(z.number().min(min).max(max));

const boxArg = z
  .object({
    x: percent(0, 100),
    y: percent(0, 100),
    width: percent(0.1, 400),
    height: percent(0.1, 400),
  })
  .strict();
const endsArg = z
  .object({
    x1: percent(-50, 150),
    y1: percent(-50, 150),
    x2: percent(-50, 150),
    y2: percent(-50, 150),
  })
  .strict();

const styleArgs = {
  fill: colourArg.optional(),
  stroke: colourArg.optional(),
  strokeWidth: percent(0.05, 10).optional(),
  strokeStyle: z.enum(SHAPE_STROKE_STYLES).optional(),
  startCap: z.enum(SHAPE_CAPS).optional(),
  endCap: z.enum(SHAPE_CAPS).optional(),
  cornerRadius: percent(0, 50).optional(),
  headSize: percent(2, 8).optional(),
  label: z.string().optional().describe('a badge’s text, up to 8 characters'),
  labelColor: colourArg.optional(),
  knobs: z
    .record(z.string(), numeric(z.number()))
    .optional()
    .describe('the shape’s own knobs by name, as search_elements lists them'),
};

/**
 * A box shape's params with its centre moved just enough that what it draws — outline, stroke
 * and all, as `shapeBounds` rasterises it — lies inside the frame, the way `add_text_layer`
 * keeps its text box in frame (#150). An axis the drawing is bigger than is left where it was
 * asked (a frame larger than the picture is meant to be), and so is a line or an arrow: its
 * ends are the target it points at and where it comes from, and may start off the frame.
 *
 * Only the frame is enforced, not the 10% safe margin: a callout sits where its target is, so
 * a box around a toolbar button at the top edge belongs there (the critic's
 * `element_safe_area` exempts shapes for the same reason).
 */
export function shapeBoxInFrame(
  params: Readonly<Record<string, unknown>>,
  resolution: { readonly width: number; readonly height: number },
): Record<string, unknown> {
  const descriptor = typeof params.shape === 'string' ? shapeDescriptor(params.shape) : undefined;
  if (descriptor?.frame !== 'box' || typeof params.x !== 'number' || typeof params.y !== 'number') {
    return { ...params };
  }
  const bounds = shapeBounds(params, resolution.width, resolution.height);
  if (bounds === null) return { ...params };
  // Pixels to move so [start, start + size] lies inside [0, frame]; 0 when it already does or
  // cannot. `shapeBounds` floors and ceils to whole pixels, so the move is exact.
  const into = (start: number, size: number, frame: number): number =>
    size > frame ? 0 : start < 0 ? -start : Math.min(0, frame - (start + size));
  const dx = into(bounds.x, bounds.width, resolution.width);
  const dy = into(bounds.y, bounds.height, resolution.height);
  return {
    ...params,
    x: params.x + (dx / resolution.width) * 100,
    y: params.y + (dy / resolution.height) * 100,
  };
}

/** The param changes a tool call's style, box and ends ask for; refuses a colour it cannot read. */
/**
 * Why a lane the model named for a shape cannot take it, or `null` when it can.
 *
 * The shared builder (`buildAddShapeOps`) quietly falls back to the ordinary choice for a named
 * lane it cannot use, which suits the Shapes tab (a drop on the footage still lands the shape).
 * For the agent it hid the mistake: a `trackId` that named nothing, or a picture lane, put the
 * shape somewhere the model never asked for and never heard about (AL43). A named lane is
 * honoured or refused. A named graphics lane that is merely busy over the span is still the
 * allocator's to resolve: it stacks the shape on another lane where it is valid.
 *
 * No echo of the id: the repeated-failure guard keys on this text, and a new wrong id each attempt
 * must not read as progress.
 */
function namedShapeLaneProblem(
  tracks: readonly { id: string; type: string; locked?: boolean | undefined }[],
  trackId: string,
): string | null {
  const lane = tracks.find((track) => track.id === trackId);
  if (lane === undefined) {
    return (
      'trackId names no track on the timeline. Leave trackId out and the shape lands on a ' +
      'graphics lane with room (a new one if needed), or name a graphics lane from get_timeline.'
    );
  }
  if (lane.type !== 'overlay') {
    return (
      'Shapes go on a graphics lane, and trackId names a picture or audio lane. Leave trackId ' +
      'out, or name a graphics lane from get_timeline.'
    );
  }
  if (lane.locked === true) {
    return 'trackId names a locked lane. Leave trackId out, or name an unlocked graphics lane.';
  }
  return null;
}

function styleChanges(args: { readonly [key: string]: unknown }): Record<string, unknown> {
  const box = args.box as Record<string, number> | undefined;
  const ends = args.ends as Record<string, number> | undefined;
  const changes: Record<string, unknown> = { ...box, ...ends };
  for (const key of ['fill', 'stroke', 'labelColor'] as const) {
    const raw = args[key];
    if (typeof raw !== 'string') continue;
    const colour = shapeColour(raw);
    if (colour === undefined) {
      throw new ToolRefusalError(
        `${key} must be a colour: #rrggbb, #rrggbbaa, a name like yellow or red, or none.`,
      );
    }
    changes[key] = colour;
  }
  for (const key of [
    'strokeWidth',
    'strokeStyle',
    'startCap',
    'endCap',
    'cornerRadius',
    'headSize',
    'label',
  ] as const) {
    if (args[key] !== undefined) changes[key] = args[key];
  }
  const knobs = args.knobs as Readonly<Record<string, number>> | undefined;
  return { ...changes, ...knobs };
}

function shapeClip(ctx: ToolContext, clipId: string) {
  const clip = ctx.project.timeline.tracks
    .flatMap((track) => track.clips)
    .find((c) => c.id === clipId);
  if (clip === undefined || shapeClipParams(clip) === null) {
    throw new ToolRefusalError(
      `"${clipId}" is not a shape. Read the timeline with get_timeline for shape clip ids, or add one with add_shape.`,
    );
  }
  return clip;
}

const ANIMATION_KIND_IDS = Object.keys(ANIMATION_KINDS) as [AnimationKind, ...AnimationKind[]];
const TEXT_ENTRANCE_KIND_IDS = Object.keys(
  TEXT_ENTRANCE_KINDS,
) as (keyof typeof TEXT_ENTRANCE_KINDS)[];

/** One end of an element's animation, as the model names it. */
const animationEdge = z
  .object({
    kind: z.enum(ANIMATION_KIND_IDS),
    seconds: numeric(z.number().positive()).optional(),
  })
  .strict();

/** The In, which also takes what only a text overlay can enter with. */
const entranceEdge = animationEdge.extend({
  kind: z.enum([...ANIMATION_KIND_IDS, ...TEXT_ENTRANCE_KIND_IDS]),
});

const PRESET_LIST = FEATURED.map(({ preset }) => `${preset.id} (${preset.name})`).join(', ');
const FEATURED_IDS = FEATURED_SHAPE_PRESET_IDS.join(', ');

/** The most rows search_elements returns, and how many when the model does not say. */
const SEARCH_LIMIT_MAX = 30;
const SEARCH_LIMIT_DEFAULT = 12;

/**
 * How an element is drawn, which is what makes two of them sit together in one film. The catalogue
 * records it as the pack: the sticker library is Fluent Emoji 3D, the icons are Lucide's strokes,
 * and the shapes are flat vectors but for the ones drawn by hand.
 */
const LOOKS = {
  'hand-drawn': 'hand-drawn',
  flat: 'flat vector',
  line: 'line icon',
  'emoji-3d': '3D emoji',
} as const;
type Look = keyof typeof LOOKS;

/** What the shape catalogue's hand-drawn shapes are called; their style is only in the id. */
const HAND_DRAWN_SHAPE = /^hand-drawn-/u;

/**
 * The words that name a look. "line" alone and "outline" are not here: a line and an outlined box
 * are things to find.
 */
const LOOK_WORDS: readonly (readonly [Look, RegExp])[] = [
  [
    'hand-drawn',
    /\b(?:hand[- ]?drawn|hand[- ]?made|doodles?|scribbl(?:es?|ed)|sketch(?:es|ed|y)?)\b/giu,
  ],
  ['line', /\b(?:line[- ](?:icons?|art|drawings?|drawn)|lucide)\b/giu],
  ['emoji-3d', /\b(?:3d|emojis?)\b/giu],
  ['flat', /\bflat(?:[- ]vectors?)?\b/giu],
];

/** What a query asks for: the look it names, if any, and the thing itself. */
interface AskedElement {
  readonly look?: Look;
  readonly subject: string;
}

/** Splits a query's look from its subject: "hand drawn arrow" is an arrow, drawn by hand. */
function readLook(query: string): AskedElement {
  for (const [look, wording] of LOOK_WORDS) {
    const subject = query.replace(wording, ' ');
    if (subject !== query) return { look, subject: subject.replace(/\s+/gu, ' ').trim() };
  }
  return { subject: query };
}

/** Said with every search that offers a sticker, because a glyph in the answer hides it. */
const STICKERS_ARE_3D =
  'Every sticker is a glossy 3D emoji (one pack, Microsoft Fluent). It reads as a chat reaction; ' +
  'for a drawn or graphic mark use a shape: hand-drawn, flat vector or line icon.';

const ONLY_3D_STICKERS =
  'There are no stickers in that look: every sticker is a glossy 3D emoji. Search without kind for ' +
  'shapes in it.';

const NOTHING_IN_THAT_LOOK =
  'Nothing in that look matches the rest of the query, so these are all the elements in it.';

/** Every shape `query` finds, one row per shape with the styles it comes in. */
function shapeRows(
  query: string,
  category: (typeof SHAPE_CATEGORIES)[number] | 'icons' | undefined,
): { readonly rows: ReturnType<typeof elementRow>[]; readonly total: number } {
  const { hits } = searchShapes(query, category);
  const shapes = new Map<
    string,
    { shape: ShapeDescriptor; styles: { id: string; name: string }[] }
  >();
  for (const { shape, preset } of hits) {
    const row = shapes.get(shape.id) ?? { shape, styles: [] };
    row.styles.push({ id: preset.id, name: preset.name });
    shapes.set(shape.id, row);
  }
  return {
    rows: [...shapes.values()].map(({ shape, styles }) => elementRow(shape, styles)),
    total: shapes.size,
  };
}

type ElementRow = ReturnType<typeof elementRow> | ReturnType<typeof stickerRow>;

/** The shapes in the look a query names; the whole look when nothing in it is the subject. */
function shapesInLook(
  asked: AskedElement,
  category: (typeof SHAPE_CATEGORIES)[number] | 'icons' | undefined,
): { readonly rows: readonly ElementRow[]; readonly total: number; readonly missed: boolean } {
  const { look, subject } = asked;
  if (look === undefined) return { ...shapeRows(subject, category), missed: false };
  // Icons are listed for an empty query only when they are the scope.
  const scope = category ?? (look === 'line' ? 'icons' : undefined);
  const inLook = (query: string) =>
    shapeRows(query, scope).rows.filter((row) => row.look === LOOKS[look]);
  const rows = inLook(subject);
  if (rows.length > 0) return { rows, total: rows.length, missed: false };
  const all = look === 'hand-drawn' ? inLook('') : [];
  return { rows: all, total: all.length, missed: all.length > 0 };
}

/**
 * The rows with the looks taking turns, each look best first. Stickers used to lead every search,
 * so "star" or "fire" put a run of 3D emoji in front of everything else that is one.
 */
function eachLookInTurn(rows: readonly ElementRow[]): readonly ElementRow[] {
  const byLook = Object.values(LOOKS).map((look) => rows.filter((row) => row.look === look));
  const deepest = Math.max(0, ...byLook.map((group) => group.length));
  return Array.from({ length: deepest }, (_, index) =>
    byLook.flatMap((group) => group.slice(index, index + 1)),
  ).flat();
}

/** One search_elements row for a sticker: the elementId add_sticker takes, and what it is. */
function stickerRow(item: StickerItem) {
  return {
    elementId: item.id,
    kind: 'sticker' as const,
    look: LOOKS['emoji-3d'] as string,
    name: item.name,
    glyph: item.glyph,
    category: item.collections[0] ?? item.group,
    tags: item.keywords.slice(0, 6),
    frame: 'box' as const,
    aspect: 1,
    knobs: [],
    labelled: false,
    styles: [],
    animated: false,
    license: 'MIT (Fluent Emoji by Microsoft)',
    attributionRequired: false,
  };
}

/** One search_elements row: a shape, the styles it comes in, and what add_shape can set on it. */
function elementRow(shape: ShapeDescriptor, styles: readonly { id: string; name: string }[]) {
  const icon = shape.id.startsWith(SHAPE_ICON_PREFIX);
  return {
    elementId: shape.id,
    kind: 'shape' as const,
    look: LOOKS[icon ? 'line' : HAND_DRAWN_SHAPE.test(shape.id) ? 'hand-drawn' : 'flat'] as string,
    name: shape.name,
    category: icon ? 'icons' : shape.category,
    tags: shape.tags,
    frame: shape.frame,
    aspect:
      shape.frame === 'box'
        ? Math.round((shape.defaults.width / shape.defaults.height) * 100) / 100
        : null,
    knobs: shape.knobs.map(({ name, min, max, default: value }) => ({
      name,
      min,
      max,
      default: value,
    })),
    labelled: shape.labelled === true,
    styles,
    animated: false,
    license: icon ? 'ISC (Lucide)' : 'first-party',
    attributionRequired: false,
  };
}

export const ELEMENT_TOOLS: readonly ToolSpec[] = [
  readTool(
    {
      name: 'search_elements',
      description:
        'Find stickers for add_sticker and shapes for add_shape by what they are or are for. ' +
        'Stickers are glossy 3D emoji — 🔥, 👍, 🎉, "party", "money", "thumbs up"; shapes are ' +
        'callouts — "box", "curved arrow", "speech bubble", "numbered badge", "check", and every ' +
        'Lucide icon (icon/<name>). kind narrows it to sticker or shape; without it you get both. ' +
        'Each row names its look: hand-drawn, flat vector, line icon or 3D emoji; put one in the ' +
        'query ("hand-drawn arrow", "line icon flame") for only that look. Each row has the elementId to pass on, and for a shape its styles (preset ' +
        'ids, also valid as shape), whether it is placed by a box or two ends, its knobs with ' +
        'their ranges, and whether it takes a label. category narrows shapes: ' +
        `${SHAPE_CATEGORIES.join(', ')}, or icons; collection narrows stickers: reactions, ` +
        'celebrate, hands, hearts, tech, arrows, symbols, money, food, nature, animals, travel, ' +
        'objects.',
    },
    z
      .object({
        query: z.string().describe('words to find (a sticker also by its emoji); empty lists'),
        kind: z.enum(['shape', 'sticker']).optional(),
        category: z.enum([...SHAPE_CATEGORIES, 'icons']).optional(),
        collection: z.string().min(1).optional(),
        limit: numeric(z.number().int().min(1).max(SEARCH_LIMIT_MAX)).optional(),
      })
      .strict(),
    (a, ctx) => {
      const limit = a.limit ?? SEARCH_LIMIT_DEFAULT;
      const asked = readLook(a.query);
      const head = {
        query: a.query,
        ...(a.kind !== undefined ? { kind: a.kind } : {}),
        ...(a.category !== undefined ? { category: a.category } : {}),
        ...(a.collection !== undefined ? { collection: a.collection } : {}),
      };
      const answer = (rows: readonly ElementRow[], total: number, ...notes: readonly string[]) => {
        const results = rows.slice(0, limit);
        const said = notes.filter((text) => text !== '');
        return {
          ...head,
          results,
          returned: results.length,
          total,
          ...(said.length === 0 ? {} : { note: said.join(' ') }),
        };
      };
      const stickersHere = ctx.placesStickers !== false;
      const wantsShapes =
        a.kind === 'shape' || (a.kind === undefined && asked.look !== 'emoji-3d') || !stickersHere;
      // Stickers come in one look, so naming another one rules them all out.
      const wantsStickers =
        a.kind !== 'shape' &&
        stickersHere &&
        (asked.look === undefined || asked.look === 'emoji-3d');

      if (a.kind === 'sticker' && !stickersHere) return answer([], 0, NO_STICKERS_HERE);
      if (a.kind === 'sticker' && !wantsStickers) return answer([], 0, ONLY_3D_STICKERS);
      const found = wantsShapes
        ? shapesInLook(asked, a.category)
        : { rows: [], total: 0, missed: false };
      const missed = found.missed ? NOTHING_IN_THAT_LOOK : '';
      if (!wantsStickers) {
        const absent = a.kind === undefined && !stickersHere ? NO_STICKERS_HERE : '';
        return answer(found.rows, found.total, missed, absent);
      }
      // The sticker catalogue is loaded on first use; a shape-only search never pays for it.
      return loadStickerCatalog().then((catalog) => {
        const stickers = searchStickers(catalog, asked.subject, {
          ...(a.collection !== undefined ? { collection: a.collection } : {}),
          // Only a host that ships the packaged set can place a packaged sticker (EL6b).
          ...(ctx.packagedStickers === true ? { includePackaged: true } : {}),
        });
        const rows = eachLookInTurn([...found.rows, ...stickers.items.map(stickerRow)]);
        return answer(
          rows,
          found.total + stickers.total,
          missed,
          stickers.total > 0 ? STICKERS_ARE_3D : '',
        );
      });
    },
  ),
  analysisTool(
    {
      name: 'add_sticker',
      description:
        'Put a sticker — a glossy 3D emoji such as 🔥, 👍 or 🎉 — over the picture ' +
        'for a timeline range. elementId comes from search_elements (kind: ' +
        'sticker). start and end are timeline seconds (end defaults to 3 s after ' +
        'start). xPercent/yPercent place its centre in percent of the frame (50/50 ' +
        'is the middle); sizePercent is its height in percent of the frame height ' +
        '(30 by default; less on a tall or 4K frame so it stays sharp). It is ' +
        'copied into the project and lands on an overlay track with room. Keep it ' +
        'off faces and the caption area — look with get_frame.',
      // The file is copied by the desktop app's main process; the standalone MCP server has no
      // materialiser (plan/elements 06 §5), so it neither advertises nor accepts this.
      hostUiOnly: true,
    },
    z
      .object({
        elementId: z.string().regex(STICKER_ID_PATTERN),
        start: seconds,
        end: seconds.optional(),
        xPercent: percent(0, 100).optional(),
        yPercent: percent(0, 100).optional(),
        sizePercent: percent(2, 100).optional(),
        rotation: numeric(z.number().min(-360).max(360)).optional(),
        trackId: z.string().min(1).optional(),
      })
      .strict(),
  ),
  mutateTool(
    {
      name: 'add_shape',
      description:
        'Add a shape over the picture for a timeline range: a highlight box around a button, an ' +
        'arrow pointing at something, an ellipse, a translucent marker over a line of text, an ' +
        `underline, a numbered badge, a star, an icon. shape is a staple — ${PRESET_LIST} — or ` +
        'an elementId or style from search_elements (stars, bubbles, frames, badges, icons). ' +
        "label is a badge's text (up to 8 characters); knobs sets the shape's own knobs by " +
        'name. Boxes take box {x, y, width, height}: the centre in percent of the frame ' +
        '(50/50 is the middle) and the size in percent of the frame height, like ' +
        'add_text_layer. Lines and arrows take ends {x1, y1, x2, y2} in percent of the ' +
        'frame; the arrow head is at x2/y2, so point it at the target from empty space. ' +
        'Without a box or ends the shape lands centred. fill/stroke take a colour or none; ' +
        'strokeWidth is a percent of the frame height. It goes on an overlay track with ' +
        'room (a new one if needed). Look with get_frame to place it on what is on screen.',
    },
    z
      .object({
        shape: z.string().min(1),
        start: seconds,
        end: seconds,
        box: boxArg.optional(),
        ends: endsArg.optional(),
        ...styleArgs,
        rotation: numeric(z.number().min(-360).max(360)).optional(),
        trackId: z.string().min(1).optional(),
      })
      .strict(),
    (a, ctx) => {
      if (!(a.end > a.start)) {
        throw new ToolRefusalError('end must be after start. Give the shape a time range.');
      }
      const presetId = resolveShapePresetId(a.shape);
      if (presetId === undefined) {
        // No echo of the id: the repeated-failure guard keys on this text, and a new wrong id
        // each attempt must not read as progress.
        throw new ToolRefusalError(
          `That shape is not in the catalogue. Find one with search_elements, or use a staple: ${FEATURED_IDS}.`,
        );
      }
      const params = shapeBoxInFrame(
        { ...presetShapeParams(presetId)!, ...styleChanges(a) },
        ctx.project.resolution,
      );
      const problem = shapeParamsProblem(params);
      if (problem !== null) throw new ToolRefusalError(problem);
      if (a.trackId !== undefined) {
        const laneProblem = namedShapeLaneProblem(ctx.project.timeline.tracks, a.trackId);
        if (laneProblem !== null) throw new ToolRefusalError(laneProblem);
      }
      const placed = buildAddShapeOps(ctx.project.timeline, params, a.start, a.end, a.trackId);
      const ops: Operation[] = [...placed.operations];
      if (a.rotation !== undefined && a.rotation !== 0) {
        ops.push({
          type: 'add_keyframes',
          clipId: placed.clipId,
          keyframes: [
            {
              id: `${placed.clipId}__rotation`,
              time: 0,
              property: 'rotation',
              value: a.rotation,
              easing: 'linear',
            },
          ],
        });
      }
      return ops;
    },
  ),
  mutateTool(
    {
      name: 'set_shape_style',
      description:
        'Restyle or move one shape added with add_shape: fill and stroke colours ' +
        '(or none), stroke width and style, caps on a line or arrow, corner radius, ' +
        "arrow head size, a badge's label and its colour, the shape's other knobs, " +
        'and its box or ends (same units as add_shape). Only what you pass changes. ' +
        'A change that would leave the shape drawing nothing is refused.',
    },
    z
      .object({
        clipId: z.string().min(1),
        box: boxArg.optional(),
        ends: endsArg.optional(),
        ...styleArgs,
      })
      .strict(),
    (a, ctx) => {
      const clip = shapeClip(ctx, a.clipId);
      const changes = styleChanges(a);
      if (Object.keys(changes).length === 0) {
        throw new ToolRefusalError(
          'Nothing to change. Pass a colour, a stroke, a label, a knob, a box or ends.',
        );
      }
      const params = shapeClipParams(clip)!;
      const problem = shapeParamsProblem({ ...params, ...changes });
      if (problem !== null) throw new ToolRefusalError(problem);
      if (a.box !== undefined) {
        // A box the call moves or resizes is kept in frame like a new one.
        const placed = shapeBoxInFrame({ ...params, ...changes }, ctx.project.resolution);
        Object.assign(changes, { x: placed.x, y: placed.y });
      }
      return [setShapeParamsOp(clip, changes)];
    },
  ),
  mutateTool(
    {
      name: 'set_element_animation',
      description:
        'Animate one sticker, shape, text overlay or picture laid over the edit: ' +
        'how it comes in (in), how it leaves (out), and a loop while it is on ' +
        'screen (loop). In/out kinds: fade, pop, slide-left, slide-right, slide-up, ' +
        'slide-down (named by the way it travels), wipe, blur; in on a text overlay ' +
        'also takes typewriter (letter by letter). seconds defaults to ' +
        "the kind's own length, at most half the clip. Loop presets: pulse, float, " +
        'wiggle, bounce, spin, blink, with period (seconds per cycle) and amount ' +
        '(pulse: share of its size; float and bounce: share of the frame height; ' +
        'wiggle: degrees; spin: degrees per cycle; blink: share dimmed). null ' +
        'removes an in, out or loop; what you leave out stays. Animate the element ' +
        'that should catch the eye, not every one.',
    },
    z
      .object({
        clipId: z.string().min(1),
        in: entranceEdge.nullable().optional(),
        out: animationEdge.nullable().optional(),
        loop: z
          .object({
            preset: z.enum(LOOP_PRESETS),
            period: numeric(z.number().positive()).optional(),
            amount: numeric(z.number()).optional(),
          })
          .strict()
          .nullable()
          .optional(),
      })
      .strict(),
    (a, ctx) => {
      const edge = <Kind extends EntranceKind>(value: {
        readonly kind: Kind;
        readonly seconds?: number | undefined;
      }) => ({
        kind: value.kind,
        ...(value.seconds === undefined ? {} : { seconds: value.seconds }),
      });
      const plan = planElementAnimation(
        ctx.project.timeline,
        a.clipId,
        {
          ...(a.in === undefined ? {} : { in: a.in === null ? null : edge(a.in) }),
          ...(a.out === undefined ? {} : { out: a.out === null ? null : edge(a.out) }),
          ...(a.loop === undefined
            ? {}
            : {
                loop:
                  a.loop === null
                    ? null
                    : {
                        preset: a.loop.preset,
                        ...(a.loop.period === undefined ? {} : { periodSeconds: a.loop.period }),
                        ...(a.loop.amount === undefined ? {} : { amount: a.loop.amount }),
                      },
              }),
        },
        ctx.project.resolution,
      );
      if (!plan.ok) throw new ToolRefusalError(plan.detail);
      return [...plan.operations];
    },
  ),
];
