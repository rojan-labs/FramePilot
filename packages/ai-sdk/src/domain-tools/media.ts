/**
 * Media tools — finding footage, and knowing what is in it.
 *
 * Text search, visual search, similarity, description, the footage map, indexing,
 * and scene detection are one subject: everything here answers "what do I have
 * and where is the bit I want", which is the question that precedes every edit.
 * They were previously scattered through a by-kind analysis array alongside
 * colour measurement and frame grabs, which share a *mechanism* — the host runs
 * them — but not a subject.
 */
import { z } from 'zod/v4';
import type { ToolSpec } from '../tool-registry.js';
import { analysisTool } from './tool-factories.js';
import { boolean, filterString, numeric, seconds } from './tool-args.js';

const detectScenesSchema = z
  .object({
    assetId: filterString(),
    threshold: numeric(z.number().min(0).max(1)).optional(),
  })
  .strict();

// `search_media` mirrors the Python `SearchMediaArgs`; the sidecar matches over the
// brain's FTS index (plan B2.2), so the host executes it like the other analyses.
const searchMediaSchema = z
  .object({
    query: z.string().min(1),
    limit: numeric(z.number().int().min(1).max(100)).optional(),
  })
  .strict();
// `find_similar` mirrors the Python `FindSimilarArgs`; the sidecar cosine-ranks the
// brain's embeddings and blends with keyword hits (plan B3.3), degrading honestly
// to keyword-only when no embeddings model is configured.
const findSimilarSchema = z
  .object({
    query: z.string().min(1),
    limit: numeric(z.number().int().min(1).max(100)).optional(),
  })
  .strict();
// A `[start, end]` asset-seconds window shared by the visual tools. Mirrors the engine's
// `VisualSearchRequest.timeRange` validation (start <= end). Numeric-string tolerant so an
// OpenAI-compatible provider that stringifies the bounds still passes.
const visualTimeRangeSchema = z
  .tuple([seconds, seconds])
  .refine(([start, end]) => start <= end, { message: 'timeRange start must be <= end.' });
// `search_visual` mirrors the Python `SearchVisualArgs`; the sidecar embeds the query
// cross-modally, runs the vector KNN, and fuses it with caption/transcript recall into
// ranked evidence packets (plan MI5.1/§3.4). `k` mirrors the engine's 1..50 bound.
// `facts` (VU2.5) filters the ranked packets by what the shot ledger recorded, so
// "wide shots of the street" is a filter rather than a hope about the ranker. Every clause
// must hold on the same shot; a clause the footage has no fact for never matches, and a
// filter over unmeasured footage is reported as ignored rather than silently satisfied.
const visualFactsSchema = z
  .object({
    shotSize: z.array(z.string().trim().min(1)).min(1).optional(),
    motion: z
      .array(z.enum(['static', 'slow', 'handheld', 'fast']))
      .min(1)
      .optional(),
    entities: z.array(z.string().trim().min(1)).min(1).optional(),
    setting: z.array(z.string().trim().min(1)).min(1).optional(),
  })
  .strict();
const searchVisualSchema = z
  .object({
    query: z.string().min(1),
    k: numeric(z.number().int().min(1).max(50)).optional(),
    assetIds: z.array(z.string()).optional(),
    timeRange: visualTimeRangeSchema.optional(),
    facts: visualFactsSchema.optional(),
  })
  .strict();
// `describe_footage` mirrors the Python `DescribeFootageArgs`; the host issues a
// time-ordered visual read of ONE asset (plan §3.5) over the same `/brain/visual/search`
// substrate, so the model gets a "what am I looking at" primer without a query to craft.
const describeFootageSchema = z
  .object({
    assetId: z.string(),
    timeRange: visualTimeRangeSchema.optional(),
  })
  .strict();
// `map_footage` mirrors the Python `FootageMapRequest` (plan FI3.2); the host issues a
// time-ordered structural digest — chapters + highlights + summary — of the whole
// project (or ONE asset), with NO query. This is the first move on unfamiliar or long
// footage: get the map, then drill in with describe_footage / search_visual. `refresh`
// forces a recompute past the cached map.
const mapFootageSchema = z
  .object({
    assetId: filterString(),
    refresh: boolean().optional(),
  })
  .strict();
// `index_media` mirrors the Python `IndexMediaArgs`; the host drives the paced
// `/brain/visual/index` job (plan MI4.1) to completion (`wait`, default true) or one
// slice. `assetId` narrows the worklist; omitted indexes every visual asset the brain knows.
// `get_frame` renders ONE composited still of the timeline through the SAME compiler the
// export uses, and hands it to the model as an image. This is the only way the model can
// check what an edit LOOKS like: a caption overflowing the safe area, a punch-in cropping
// someone's head, a title on a background too busy to read — none of that is visible in
// any JSON the other read tools return.

const indexMediaSchema = z
  .object({
    assetId: filterString(),
    wait: boolean().optional(),
  })
  .strict();
// `session_context` mirrors the Python `SessionContextArgs`; it takes no arguments —
// the project is implied by the session (plan B6.3). Strict-empty so a model that
// invents parameters is rejected rather than silently ignored.

// `search_music` searches a third-party provider's catalogue for a music bed. It is
// the only tool that reaches outside the machine for MEDIA, and the reach is narrow:
// the query text goes out, tracks come back, nothing is downloaded and nothing is
// spent. Non-commercial-licensed results never appear — they are refused at the
// adapter, because no label makes one safe in a monetized video (ADR 0138).
const searchMusicSchema = z
  .object({
    // Bounded: this text is forwarded verbatim to a third-party provider, and no
    // useful music query is a paragraph long. An unbounded string is a request
    // this process should not be willing to make on the user's quota.
    query: z.string().min(1).max(200),
    limit: numeric(z.number().int().min(1).max(40)).optional(),
  })
  .strict();

// `search_stock` / `add_stock` reach a stock photo & video provider. Same narrow
// reach as `search_music`: the query text goes out, results come back, nothing is
// downloaded until `add_stock` names one.
//
// `add_stock` places a cutaway over existing picture the same way `add_clip` does
// (ADR 0169): the clip is LIFTED onto a layer in front of what it covers, which
// previews and exports identically as long as it hides what is underneath. That
// last clause is the whole rule — the preview flattens picture clips into one
// chain while the export composites them, so a placement that leaks would render
// differently from what the user saw, and those are the ones still refused
// (`stock-placement.ts#liftedStockOps`, `plan/3rd-party-sourcing/photo-video/README.md` §2).
/**
 * The two stock kinds, accepting the words a model reaches for. Run `cc907070` lost two
 * searches to `kind: Invalid option: expected one of "photo"|"video"`; "footage" and
 * "image" mean exactly one of the two and refusing them teaches nothing.
 */
const STOCK_KIND_ALIASES: Readonly<Record<string, 'photo' | 'video'>> = {
  photo: 'photo',
  photos: 'photo',
  image: 'photo',
  images: 'photo',
  picture: 'photo',
  pictures: 'photo',
  still: 'photo',
  stills: 'photo',
  video: 'video',
  videos: 'video',
  footage: 'video',
  clip: 'video',
  clips: 'video',
};
const stockKind = z.preprocess(
  (value) =>
    typeof value === 'string' ? (STOCK_KIND_ALIASES[value.trim().toLowerCase()] ?? value) : value,
  z.enum(['photo', 'video']),
);

const searchStockSchema = z
  .object({
    // Bounded for the same reason as `search_music`: forwarded verbatim to a
    // third-party provider, on the user's metered quota.
    query: z.string().min(1).max(200),
    kind: stockKind,
    limit: numeric(z.number().int().min(1).max(40)).optional(),
    orientation: z.enum(['landscape', 'portrait', 'square']).optional(),
  })
  .strict();

const addStockSchema = z
  .object({
    remoteId: z.string().min(1),
    kind: stockKind,
    atSeconds: numeric(z.number().min(0)).optional(),
  })
  .strict();

export const MEDIA_TOOLS: readonly ToolSpec[] = [
  analysisTool(
    {
      name: 'detect_scenes',
      description:
        "Find the scene cuts in an asset's video, in source seconds.",
    },
    detectScenesSchema,
  ),
  analysisTool(
    {
      name: 'search_media',
      description:
        'Search the words of the transcript, markers and asset names ("find where I said X"). ' +
        'Times come back in timeline seconds.',
    },
    searchMediaSchema,
  ),
  analysisTool(
    {
      name: 'find_similar',
      description:
        "Find moments like a described one across the project's media, where the exact words " +
        'may differ ("shots similar to this").',
    },
    findSimilarSchema,
  ),
  analysisTool(
    {
      name: 'search_visual',
      description:
        'Search what is on screen across the footage, to ground any edit that depends on ' +
        'content ("cut to the product shot", "find the b-roll of the city"). Hits are ranked ' +
        'by the picture alone, in source seconds; find speech with search_media or the ' +
        'transcript. facts filters by what was measured: shotSize (CU/MS/WS…), motion ' +
        '(static/slow/handheld/fast), entities, setting.',
      capabilities: ['analysis', 'visual'],
    },
    searchVisualSchema,
  ),
  analysisTool(
    {
      name: 'describe_footage',
      description:
        'Walk one asset in time order, reading its scene descriptions from start to end, ' +
        'before you plan cuts on it. Use search_visual to look for a specific thing across ' +
        'all the footage. Times are source seconds; timeRange limits the walk.',
      capabilities: ['analysis', 'visual'],
    },
    describeFootageSchema,
  ),
  analysisTool(
    {
      name: 'map_footage',
      description:
        'Map the footage with no query: the first read on unfamiliar or long material. ' +
        'Returns the chapters and highlights in time order. Read timeBase before acting on a ' +
        'time: "timeline" means timeline seconds, "asset" means that footage\'s own source ' +
        'seconds. Assets in unplacedAssets are not on the timeline, so their times are always ' +
        'source seconds. Look closer at a chapter with describe_footage. assetId maps one ' +
        'asset; refresh ignores the cached map.',
      capabilities: ['analysis', 'visual'],
    },
    mapFootageSchema,
  ),
  analysisTool(
    {
      name: 'index_media',
      description:
        'Build (or finish) the visual index that search_visual and describe_footage read. ' +
        'Call it when a visual search reports the footage is not indexed. It takes minutes on ' +
        'long footage and resumes where it stopped. wait: false returns once it has started. ' +
        'assetId indexes one asset; left out, every video and image. Needs an embedding key.',
      capabilities: ['analysis', 'visual'],
    },
    indexMediaSchema,
  ),
  analysisTool(
    {
      name: 'search_music',
      description:
        'Search for background music by mood or instrument ("calm piano", "driving synth"), ' +
        'not a song title, or for a sound effect by what it is ("whoosh", "camera shutter"). ' +
        'Use two or three words: a longer query is cut to its opening words. Every result is ' +
        'cleared for monetized video, and some require crediting the artist. The library ' +
        'gives no tempo, key, energy or section structure, so you cannot rank candidates by ' +
        "those: to know a track's rhythm, add it with add_music and run detect_beats; undo " +
        'removes it. If you chose on mood and title, say so.',
      // Executes in the Electron main process (the provider network lives there and
      // the sidecar has no route for it), so the standalone MCP server neither
      // advertises nor accepts it. Desktop Agent mode is unaffected — this flag
      // gates the MCP surface only, as `professional_*` already relies on.
      hostUiOnly: true,
    },
    searchMusicSchema,
  ),
  analysisTool(
    {
      name: 'search_stock',
      description:
        'Search a stock library for a shot the footage does not contain, by subject ("city ' +
        'skyline at dusk", "hands typing"). Use it only when the script calls for something ' +
        'the editor never shot: on a screen recording or product demo, a punch-in or reframe ' +
        "of their own frame is almost always better. orientation follows the project's frame " +
        'when left out; never source landscape footage for a vertical cut.',
      // Executes in the Electron main process (the provider network and the API
      // key live there), so the standalone MCP server neither advertises nor
      // accepts it — same gate as `search_music`.
      hostUiOnly: true,
    },
    searchStockSchema,
  ),
  analysisTool(
    {
      name: 'add_stock',
      description:
        'Download a photo or clip from search_stock into the project. With atSeconds it also ' +
        'lands on the timeline as a cutaway, on a track in front of the footage there. ' +
        'Without it the file waits in the media bin, so you can gather candidates and place ' +
        'them with add_clip. It is refused when the clip could not hide what it covers (an ' +
        'unmeasured or odd-shaped source) or would bury another cutaway.',
      // Main-process only, like `search_stock` — see the note there.
      hostUiOnly: true,
    },
    addStockSchema,
  ),
];
