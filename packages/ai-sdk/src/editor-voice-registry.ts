/**
 * @framepilot/ai-sdk/editor-voice-registry — the editor voice, speaking this registry.
 *
 * `editor-voice.ts` is deliberately registry-free: it takes the tool and parameter names it
 * should recognise as arguments, so it can be tested against any vocabulary and can never
 * join an import cycle with the tools it describes. This module is where the real registry
 * is read, once, and handed to it. Both the orchestrator (events leaving a run) and the
 * sidebar (text it prints from a raw tool result) get their voice here, so the two can never
 * disagree about what counts as a tool name.
 */
import type { Project } from '@framepilot/timeline-schema';
import { createEditorVoice, type EditorVoice } from './editor-voice.js';
import { TOOL_REGISTRY } from './tool-registry.js';

/** The registry's own words: the closed vocabulary the editor voice rewrites. */
let vocabulary:
  { readonly toolNames: readonly string[]; readonly parameterNames: readonly string[] } | undefined;

/**
 * Every tool name and every parameter name any tool takes, read off the registry once.
 *
 * Closed sets on purpose. The editor voice rewrites the model's prose, and a rule that
 * rewrote "anything that looks like an identifier" would eventually rewrite something the
 * editor typed. A token is treated as a tool or a parameter only because the registry says
 * it is one.
 */
export function registryVocabulary(): {
  readonly toolNames: readonly string[];
  readonly parameterNames: readonly string[];
} {
  if (vocabulary) return vocabulary;
  const parameterNames = new Set<string>();
  const walk = (schema: unknown): void => {
    if (schema === null || typeof schema !== 'object') return;
    if (Array.isArray(schema)) {
      for (const member of schema) walk(member);
      return;
    }
    const record = schema as Record<string, unknown>;
    const properties = record['properties'];
    if (properties !== null && typeof properties === 'object') {
      for (const [name, child] of Object.entries(properties)) {
        parameterNames.add(name);
        walk(child);
      }
    }
    for (const key of ['items', 'anyOf', 'oneOf', 'allOf']) walk(record[key]);
  };
  for (const tool of TOOL_REGISTRY) walk(tool.parameters);
  vocabulary = {
    toolNames: TOOL_REGISTRY.map((tool) => tool.name),
    parameterNames: [...parameterNames],
  };
  return vocabulary;
}

/**
 * The editor voice for `project`, knowing every registered tool and parameter name.
 *
 * @param project - The project whose clips, tracks and assets it should name; omit for a
 *   voice that only knows the registry (it still words tool names and stray ids plainly).
 */
export function editorVoiceFor(project?: Project): EditorVoice {
  return createEditorVoice({ ...registryVocabulary(), ...(project ? { project } : {}) });
}
