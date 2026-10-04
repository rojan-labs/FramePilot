/**
 * @framepilot/ai-sdk/names — human-readable names for timeline ids
 * (Phase 11 progress-clarity pass, ADR 0033 amendment).
 *
 * The event stream reads as machine noise when clips/tracks/assets are shown by id
 * (`clip_7`, `video_1`). {@link projectNames} builds a pure, deterministic resolver
 * from the current {@link Project} so reasoning summaries, plan steps, tool cards, and
 * reference chips can say "Intro.mp4" / "Video 1" instead. It never mutates the project
 * and falls back to the raw id when nothing better exists (so it is always safe).
 */
import { syntheticClipKind } from '@framepilot/editor-core';
import {
  SHAPE_EFFECT_TYPE,
  shapeDescriptor,
  type Asset,
  type Clip,
  type Project,
} from '@framepilot/timeline-schema';
import { indexFor } from './project-index.js';

/** Resolves editor ids → friendly labels. Every method is total (falls back to the id). */
export interface ProjectNames {
  /**
   * A clip's label, as the timeline shows it: a text overlay by its words, a shape by its
   * name, a caption cue by what it says, anything else by its source file — else the clip id.
   */
  clip(id: string): string;
  /** A track's label — a type-indexed name like "Video 1", else the track id. */
  track(id: string): string;
  /** An asset's label — its file name (basename of the path), else the asset id. */
  asset(id: string): string;
}

/** Basename of a media path (mirrors web-editor's `assetDisplayName`). */
function baseName(asset: Asset | undefined, fallback: string): string {
  if (!asset) return fallback;
  // split() always yields ≥1 element, so pop() is a string; the ?? '' is defensive.
  /* v8 ignore next */
  const base = asset.path.split(/[/\\]/).pop() ?? '';
  return base.length > 0 ? base : fallback;
}

/** A text overlay or caption line longer than this is ellipsised: a label is not the copy. */
const CLIP_TEXT_LABEL_MAX_CHARS = 40;

/**
 * Words on one line, quoted — how a text overlay or a caption cue is named. `undefined`
 * for blank text, so the caller names the thing by its kind instead.
 */
export function quotedWords(text: string): string | undefined {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat === '') return undefined;
  const shown =
    flat.length <= CLIP_TEXT_LABEL_MAX_CHARS
      ? flat
      : `${flat.slice(0, CLIP_TEXT_LABEL_MAX_CHARS - 1).trimEnd()}…`;
  return `“${shown}”`;
}

/**
 * A label for a clip that has no media file behind it, or `undefined` for one that does.
 *
 * WHY: these fell through to the clip id. A text overlay, a shape and a caption cue carry a
 * sentinel `assetId`, so "its source asset's file name" had nothing to resolve, and every
 * surface that names a clip — tool cards, the end-of-run receipt, the action chips — printed
 * `text__layer_overlay_5_2133` at the editor (desktop runs `09d97de5`, `b1bfc5b9`). The
 * timeline itself labels these by what they are (`TimelineView.tsx#clipLabel`); this is the
 * same rule, so the sidebar and the timeline call one thing by one name.
 */
function syntheticClipLabel(clip: Clip): string | undefined {
  const kind = syntheticClipKind(clip.assetId);
  if (kind === null) return undefined;
  if (kind === 'text') {
    const text = clip.effects?.find((effect) => effect.type === 'text')?.params?.['text'];
    return (typeof text === 'string' ? quotedWords(text) : undefined) ?? 'text overlay';
  }
  if (kind === 'caption') {
    const words = clip.captionCue?.text;
    const said = typeof words === 'string' ? quotedWords(words) : undefined;
    return said === undefined ? 'caption' : `caption ${said}`;
  }
  const shape = clip.effects?.find((effect) => effect.type === SHAPE_EFFECT_TYPE)?.params?.[
    'shape'
  ];
  return (typeof shape === 'string' ? shapeDescriptor(shape)?.name : undefined) ?? 'shape';
}

/** Title-case a track type for a friendly prefix ("video" → "Video"). */
function typeLabel(type: string): string {
  return type.replace(/^./, (c) => c.toUpperCase());
}

/**
 * Build a name resolver for `project`. Precomputes id→name maps once so repeated
 * lookups during a streaming run are O(1) and allocation-free.
 *
 * @param project - The project whose ids are being described.
 * @returns A {@link ProjectNames} whose methods always return a non-empty label.
 */
/** Resolver cache per project snapshot — an agent run calls projectNames every
 *  step and every event description; the project is immutable between edits, so
 *  the resolver (like the {@link indexFor} it reads) is built at most once. */
const namesCache = new WeakMap<Project, ProjectNames>();

export function projectNames(project: Project): ProjectNames {
  const cached = namesCache.get(project);
  if (cached) return cached;
  // Entity lookup comes from the shared project index (built once per snapshot).
  const { assetById } = indexFor(project);

  // Clip → what the timeline calls it: its words or shape, else its source asset's file name.
  const clipName = new Map<string, string>();
  // Track → a "Type N" label, numbered per type in track order (Video 1, Video 2…).
  const trackName = new Map<string, string>();
  const perTypeCount = new Map<string, number>();
  for (const track of project.timeline.tracks) {
    const next = (perTypeCount.get(track.type) ?? 0) + 1;
    perTypeCount.set(track.type, next);
    trackName.set(track.id, `${typeLabel(track.type)} ${next}`);
    for (const clip of track.clips) {
      clipName.set(
        clip.id,
        syntheticClipLabel(clip) ?? baseName(assetById.get(clip.assetId), clip.id),
      );
    }
  }

  const names: ProjectNames = {
    clip: (id) => clipName.get(id) ?? id,
    track: (id) => trackName.get(id) ?? id,
    asset: (id) => baseName(assetById.get(id), id),
  };
  namesCache.set(project, names);
  return names;
}
