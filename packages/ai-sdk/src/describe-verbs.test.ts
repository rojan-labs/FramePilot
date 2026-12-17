/**
 * Every registered tool has an editor-facing verb.
 *
 * The activity row's title is `describeToolCall`, and a tool with no entry in its verb
 * table falls back to the tool's own name with the underscores removed — the tool name,
 * shown to the editor, on the one row they always see. 48 of 122 tools did (2026-10-04).
 * A new tool therefore has to say what it does in editing words before it ships.
 */
import { describe, expect, it } from 'vitest';
import { describeToolCall } from './describe.js';
import { TOOL_REGISTRY } from './tool-registry.js';

/** `set_text_style` → `Set text style`: what the fallback would have printed. */
const fallback = (name: string): string =>
  name.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());

describe('describeToolCall covers the registry', () => {
  it('never titles a row with the tool name', () => {
    const untitled = TOOL_REGISTRY.map((tool) => tool.name).filter(
      (name) => describeToolCall({ name, arguments: {} }) === fallback(name),
    );
    expect(untitled).toEqual([]);
  });

  it('names what a setup call is setting up for', () => {
    expect(
      describeToolCall({ name: 'load_tools', arguments: { domains: ['captions', 'audio'] } }),
    ).toBe('Getting set up for captions, audio');
  });
});
