/**
 * Which tools a run advertises, and which it has to ask for (progressive disclosure).
 *
 * ## Why this exists
 *
 * Captured run `35746d4c` spent 62.6% of its entire context on tool schemas. Its final
 * request carried 12,823 tokens of tool definitions against 222 tokens of the transcript
 * it was captioning — 58x more about tools it *could* call than about the material it was
 * editing. Across all 21 of that run's requests: 347,108 tokens of tool schema, 25,740
 * tokens of evidence about the video. The model was asked to make editorial decisions
 * with 4.6% of its attention on the footage.
 *
 * Stage narrowing did not help. `stage-policy.ts` withholds only `analysis`-role tools,
 * and only during the three execution stages, which measured as 87 tools / 18,449 tokens
 * at every stage except `apply`/`enhance`/`repair`, where it is 75 / 15,994 — a 13% cut
 * on three stages out of eight.
 *
 * ## The shape
 *
 * A small {@link CORE} set is always advertised: everything needed to read the project and
 * make an ordinary cut. The rest is grouped into {@link ToolDomain}s that a run pins by
 * calling `load_tools`, after which they stay advertised for the remainder of the run —
 * the same lifetime as a skill loaded through `load_skill`.
 *
 * The domains are the module boundaries the registry is already assembled from
 * (`domain-tools/*.ts`), not a new taxonomy laid over them. A tool's domain is therefore
 * a fact about where it lives, which is much harder to get quietly wrong than 87
 * individual annotations would be — and a registry-shape test asserts every tool has one.
 *
 * ## What stops this from stranding a run
 *
 * A withheld tool is not an absent capability, and three things keep it reachable:
 *
 *  1. The `load_tools` description names every domain and what is in it, so the index is
 *     in front of the model on every turn at a cost of a few hundred tokens.
 *  2. Calling a tool from an unpinned domain pins that domain and says so, rather than
 *     failing as an unknown tool. A run that guesses right is not punished for it.
 *  3. Loading a skill pins the domains that skill's work needs (see `SKILL_DOMAINS`), so
 *     the caption playbook and the caption tools arrive together.
 *
 * On a provider that caches the prompt prefix a run starts with every domain pinned instead,
 * because there a change to the block costs more than its size (see {@link initialToolDomains}).
 * Nothing is left to load, so `load_tools` and every sentence about loading leave its prompt.
 */

/** A group of tools a run pins in one call. `core` is never pinned — it is always on. */
export type ToolDomain =
  | 'core'
  | 'captions'
  | 'audio'
  | 'color'
  | 'motion'
  | 'effects'
  | 'elements'
  | 'footage'
  | 'sourcing'
  | 'tracking'
  | 'masking'
  | 'media'
  | 'professional';

/**
 * What each domain holds, in the words the model reads when it decides whether to load it.
 *
 * These are the whole discovery surface — a domain the model cannot tell it needs is a
 * capability the product does not have. Written as outcomes ("cut to the beat"), never as
 * module names, because the model is choosing by what it is trying to do.
 */
export const DOMAIN_SUMMARY: Readonly<Record<Exclude<ToolDomain, 'core'>, string>> = {
  captions: 'write, restyle and emphasise captions; browse caption templates; check caption sync',
  // `transcribe` and `detect_beats` are core and music lives in `sourcing`; naming them here
  // sent a run looking for music to a domain that has none (run `6cb12e30` audit).
  audio:
    'set levels, fades and ducking on a clip or track; EQ, compression and mix moves; measure loudness (LUFS, true peak) against a target; listen back for words lost at the cuts; find and cut silence and filler words',
  // Named for the words a REQUEST uses, not only the moves. A run asked to "build a
  // professional edit" never pinned this domain across 37 minutes and six `load_tools`
  // calls, so three shipped tools were unreachable in practice — the summary is the whole
  // discovery surface, and "match shots to each other" is not what that request sounds like.
  color:
    'grade the picture — the colour and look pass of a professional edit: match shots to each other, even out exposure, apply a cinematic look, grade directly, blur a whole clip (a blurred-fill background)',
  // `set_clip_crop` lives here; a summary without "crop" or "reframe" left the one static
  // reframing tool undiscoverable to a request that asked for exactly that.
  motion:
    'keyframes, punch-ins, camera moves, speed ramps, and reframing — a crop, or a pan across a wider source; scale and position a layer (picture-in-picture, split-screen panels)',
  effects:
    'effects, transitions, blend modes and on-screen text — text overlays in designed styles and bundled fonts, and restyling them; browse what is available; verify fit',
  // Plan/elements: the words a screen-recording or product-demo request uses.
  elements:
    'stickers and emoji, and shapes over the picture — highlight boxes, arrows, circles, markers, underlines, callouts, numbered badges, stars, icons; find, place, restyle and move them, and animate them in, out and on a loop',
  footage:
    'understand the raw material: scenes, shots, what is visually in it, where each moment lives',
  // Sound effects: `search_music` queries Openverse audio, which carries Freesound's
  // commercially licensed effects — a live "whoosh" query returned 240 (2026-09-28). A
  // summary that said "music" only is how run `6cb12e30` concluded SFX could not be sourced.
  sourcing:
    'find and place stock footage, music and sound effects (whooshes, risers, impacts, ambience) from the libraries',
  // The mask half moved to `masking` (plan 11): what is left is evidence and the tracker
  // effect. Following a subject is `masking`'s — `track_object` attaches an EMPTY tracker.
  tracking: 'detect who and what is on screen, frame by frame (to follow a subject, use masking)',
  // Names the REQUESTS, not the mechanics (plan 11): nobody asks for a "matte".
  masking:
    'masks and cut-outs: find a person or object and follow it through the shot, remove backgrounds, isolate or hide people and objects, blur faces or plates, grade or effect only part of the picture, put text behind a subject, split screens and track mattes, cut-out edges',
  media: 'import media into the project and organise the bin',
  // Named for what an editor asks for. It read "resolver-gated professional editing intent
  // (rolls, slips, slides, inserts)": implementation vocabulary, and no mention of the two
  // moves a dialogue edit wants most — the J-cut and the L-cut live here and nowhere else.
  professional:
    "trim-level moves on the editor's selection: J-cuts and L-cuts (sound leading or trailing the picture), rolls, slips, slides, ripple trims, inserts and overwrites, switching camera angle",
};

/**
 * The always-advertised set: read the project, and make the ordinary cut.
 *
 * The rule for membership is "a run doing ANY editing job needs this". Reading the
 * timeline and the transcript, placing and trimming and deleting clips, tracks, markers,
 * asking the editor a question, recalling what the run already found, loading a skill or
 * a tool domain, previewing and exporting. Anything specialised to one kind of work —
 * captions, colour, audio, motion, tracking — is a domain, however common that work is.
 */
const CORE: readonly string[] = [
  // Reading the project.
  'get_timeline',
  'get_timeline_summary',
  'get_timeline_map',
  'get_transcript',
  'get_mapped_transcript',
  'get_clip',
  'get_clips',
  'get_selected_range',
  'get_project_state',
  'list_assets',
  'list_edit_boundaries',
  'map_time',
  'read_edit_signals',
  'recall_evidence',
  'session_context',
  // The ordinary cut.
  'add_clip',
  'add_clips',
  'replace_clip',
  'trim_clip',
  'split_clip',
  'delete_clip',
  'delete_clips',
  'delete_range',
  'ripple_delete',
  'move_clip',
  'reorder_clips',
  'tighten_clips',
  'add_track',
  'remove_track',
  'move_track',
  'set_track_flags',
  'add_marker',
  'remove_marker',
  // Looking at the edit and the picture, and the two measurements editing reaches for at any
  // point in a run: `get_frame` is how the agent sees its own edit, `detect_beats` measures
  // the music it places while it edits, `transcribe` is what a caption tool's precondition
  // names, and `measure_color` / `measure_subject` are the picture in numbers before a grade
  // or a title is placed. Core because every kind of edit can need them mid-run.
  'get_frame',
  'detect_beats',
  'transcribe',
  'measure_color',
  'measure_subject',
  // Talking to the editor, and to the run's own memory.
  'ask_user',
  'remember_preference',
  'load_skill',
  'load_tools',
  // The run's own plan: the conductor keeps a run going while an item is open, so the tool
  // that states what is open must never need asking for.
  'update_plan',
  // Seeing the result.
  'render_preview',
  'export_video',
];

/** Every tool that is not core, by the domain that pins it. */
const DOMAIN_MEMBERS: Readonly<Record<Exclude<ToolDomain, 'core'>, readonly string[]>> = {
  captions: [
    'caption_the_edit',
    'add_caption_layer',
    'set_caption_style',
    'set_track_caption_style',
    'auto_emphasize_captions',
    'verify_captions',
    'check_caption_legibility',
    'discover_caption_styles',
  ],
  audio: [
    'adjust_audio',
    'measure_loudness',
    'listen_to_edit',
    'analyze_silence',
    'remove_silences',
    'remove_filler_words',
    'professional_audio',
  ],
  color: [
    'apply_color_grade',
    'match_color',
    'normalize_exposure',
    'apply_look',
    'professional_color',
  ],
  motion: [
    'add_keyframes',
    'remove_keyframes',
    'punch_in',
    'reframe_pan',
    'set_clip_speed',
    'set_clip_speed_ramp',
    'set_clip_crop',
    'professional_motion',
  ],
  effects: [
    'add_text_layer',
    'set_text_style',
    'add_transition',
    'add_transitions',
    'apply_effect',
    'adjust_effect',
    'move_effect',
    'resize_effect',
    'remove_effect',
    'set_effect_enabled',
    'set_clip_blend_mode',
    'discover_effects',
    'discover_transitions',
    'discover_text_overlay_styles',
    'verify_transitions',
  ],
  elements: [
    'search_elements',
    'add_sticker',
    'add_shape',
    'set_shape_style',
    'set_element_animation',
  ],
  footage: [
    'detect_scenes',
    'search_media',
    'find_similar',
    'search_visual',
    'describe_footage',
    'map_footage',
    'index_media',
  ],
  sourcing: ['search_stock', 'add_stock', 'search_music', 'add_music'],
  tracking: ['track_object', 'detect_subjects'],
  masking: [
    'find_mask_targets',
    'create_mask',
    'remove_background',
    'put_text_behind_subject',
    'track_mask',
    // #137: a tracked mask's track baked into a clip's x/y/scale keyframes.
    'reframe_to_subject',
    'refine_mask',
    'get_masks',
    'delete_mask',
    'follow_subject',
    // MK8: split, mirror, gradient, shape presets, and track mattes / text as a mask.
    'create_shape_mask',
    'mask_with_layer',
    // MK9.2: the outline, glow and shadow around a cut-out.
    'style_cutout_edge',
    // Folded in from `tracking` (AM1.2): both steer a MASK, so they arrive with the tools
    // that make one. They are the editor-drawn-mask path the Inspector still has — a mask the
    // editor drew and selected — beside `track_mask`, which takes any mask by id.
    'professional_tracking_mask',
    'track_subject_automatically',
  ],
  media: ['add_asset', 'manage_assets'],
  professional: ['professional_edit'],
};

const BY_NAME: ReadonlyMap<string, ToolDomain> = new Map<string, ToolDomain>([
  ...CORE.map((name) => [name, 'core'] as const),
  ...Object.entries(DOMAIN_MEMBERS).flatMap(([domain, names]) =>
    names.map((name) => [name, domain as ToolDomain] as const),
  ),
]);

/** Every loadable domain, in the order the `load_tools` index lists them. */
export const LOADABLE_DOMAINS = Object.keys(DOMAIN_SUMMARY) as Exclude<ToolDomain, 'core'>[];

/**
 * The domain that pins a tool, or `undefined` for a name the registry does not hold.
 *
 * A registered tool missing from the map would be advertised nowhere and reachable by
 * nothing, so `tool-registry.test.ts` asserts the map covers the registry exactly.
 */
export function toolDomain(name: string): ToolDomain | undefined {
  return BY_NAME.get(name);
}

/** Is this tool advertised to a run that has pinned `loaded`? */
export function toolIsAdvertised(name: string, loaded: ReadonlySet<ToolDomain>): boolean {
  const domain = toolDomain(name);
  // An unmapped tool is advertised rather than hidden. The shape test makes this
  // unreachable, but failing OPEN is the right direction for a registry mistake: a tool
  // that costs tokens it should not is a worse product than one no run can reach.
  if (domain === undefined) return true;
  return domain === 'core' || loaded.has(domain);
}

/** Every tool name in a domain (used by `load_tools` to report what it just pinned). */
export function domainMembers(domain: Exclude<ToolDomain, 'core'>): readonly string[] {
  return DOMAIN_MEMBERS[domain];
}

/**
 * Domains a loaded skill needs beyond the ones its own `tools:` list implies.
 *
 * Hand-written entries are for a playbook whose work needs a domain it does not name a
 * tool from. Everything a skill DOES name is derived instead ({@link domainsForSkill}),
 * because a hand-kept table drifts the moment a skill is edited — and it had: one entry
 * for twenty-one skills, so `color-grading` pinned nothing and the colour domain went
 * unpinned across a whole 37-minute "professional edit" run.
 */
export const SKILL_DOMAINS: Readonly<Record<string, readonly Exclude<ToolDomain, 'core'>[]>> = {
  'caption-design': ['captions', 'audio'],
};

/**
 * Every domain a skill's work needs — the domains of the tools it names, plus any extra
 * this module records for it.
 *
 * A playbook and the tools it tells the run to use must arrive together: loading the
 * colour playbook and then discovering `match_color` is not advertised is a round trip
 * the run should never spend, and in practice does not spend — it edits without ever
 * reaching the tool. This is a fact about the skill, not a judgement the model makes.
 *
 * @param skillName - The skill's `name` frontmatter.
 * @param toolNames - The tools the skill's `tools:` frontmatter names.
 * @returns The domains to pin, `core` never among them.
 */
export function domainsForSkill(
  skillName: string,
  toolNames: readonly string[],
): readonly Exclude<ToolDomain, 'core'>[] {
  const domains = new Set<Exclude<ToolDomain, 'core'>>(SKILL_DOMAINS[skillName] ?? []);
  for (const toolName of toolNames) {
    const domain = toolDomain(toolName);
    if (domain !== undefined && domain !== 'core') domains.add(domain);
  }
  return [...domains];
}

/**
 * The skills whose work touches any of `domains`: the reverse of {@link domainsForSkill}.
 *
 * `load_tools` is the one call a run makes before specialised work, so its answer is where
 * the playbooks for that work get named. Run `001be135` loaded `footage` for a seven-minute
 * "match every narration beat to its shot" brief and never loaded a footage playbook; the
 * manifest that lists them sat at the top of a 13k-token prompt. Ordered by how many of
 * the loaded domains a skill covers, then manifest order, so a multi-domain load leads
 * with the playbook for the whole job.
 *
 * @param domains - The domains just loaded.
 * @param skills - The run's skills on offer, in manifest order.
 * @returns Skill names, empty when no skill touches these domains.
 */
export function skillsForDomains(
  domains: readonly string[],
  skills: Iterable<{ readonly name: string; readonly tools: readonly string[] }>,
): readonly string[] {
  const wanted = new Set(domains);
  const scored: { name: string; overlap: number }[] = [];
  for (const skill of skills) {
    const overlap = domainsForSkill(skill.name, skill.tools).filter((d) => wanted.has(d)).length;
    if (overlap > 0) scored.push({ name: skill.name, overlap });
  }
  // Array#sort is stable, so equal overlaps keep manifest order.
  return scored.sort((a, b) => b.overlap - a.overlap).map((s) => s.name);
}

/**
 * What `masking` holds when the AI masking tools are switched off (RD2.1) and only the two
 * tools folded in from `tracking` remain. The full summary would promise outcomes no tool on
 * offer can deliver — and the summary is the whole discovery surface.
 */
const MASKING_SUMMARY_TRACKING_ONLY = 'make a mask the editor drew follow its subject';

/** The tools of a domain this host can run. */
function offeredMembers(
  domain: Exclude<ToolDomain, 'core'>,
  unroutable: ReadonlySet<string>,
): readonly string[] {
  return DOMAIN_MEMBERS[domain].filter((name) => !unroutable.has(name));
}

/**
 * The domains an agent run starts with.
 *
 * Progressive disclosure pays on a provider that re-reads the whole prompt at full price. On
 * one that caches the prefix it costs more than it saves: the tool block is first in that
 * prefix, so each `load_tools` re-bills the system prompt and the whole history behind it.
 * Such a run starts with every domain this host can offer, and its tool block never changes.
 *
 * @param cachesPrefix - Whether the run's provider caches the prompt prefix.
 * @param unroutable - The tools this host cannot offer.
 * @returns A fresh ledger, which the run then owns and adds to.
 */
export function initialToolDomains(
  cachesPrefix: boolean,
  unroutable: ReadonlySet<string>,
): Set<ToolDomain> {
  if (!cachesPrefix) return new Set();
  return new Set(
    LOADABLE_DOMAINS.filter((domain) => offeredMembers(domain, unroutable).length > 0),
  );
}

/**
 * Is there nothing left for this run to load: does its ledger hold every domain this host
 * can offer?
 *
 * @param loaded - The run's ledger.
 * @param unroutable - The tools this host cannot offer.
 */
export function everyDomainLoaded(
  loaded: ReadonlySet<ToolDomain>,
  unroutable: ReadonlySet<string>,
): boolean {
  return LOADABLE_DOMAINS.every(
    (domain) => loaded.has(domain) || offeredMembers(domain, unroutable).length === 0,
  );
}

/**
 * The domain index a run is shown, given the tools this host cannot offer.
 *
 * A domain whose every tool is unroutable is left out: naming it would invite a `load_tools`
 * call that pins nothing. `masking` with its new tools switched off keeps its two older ones,
 * and is described by what those do. With nothing unroutable this is {@link DOMAIN_INDEX},
 * byte for byte, so the token goldens do not move.
 */
export function domainIndexFor(unroutable: ReadonlySet<string>): string {
  return LOADABLE_DOMAINS.flatMap((domain) => {
    const offered = offeredMembers(domain, unroutable);
    if (offered.length === 0) return [];
    const reduced = domain === 'masking' && !offered.includes('create_mask');
    return [`${domain}: ${reduced ? MASKING_SUMMARY_TRACKING_ONLY : DOMAIN_SUMMARY[domain]}`];
  }).join(' | ');
}

export const DOMAIN_INDEX = domainIndexFor(new Set());
