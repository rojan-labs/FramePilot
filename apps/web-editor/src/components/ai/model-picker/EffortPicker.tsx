/**
 * How hard the chosen model thinks, beside the model it applies to.
 *
 * Claude calls this effort and OpenAI calls it reasoning effort, so the control takes the name
 * the provider uses. `Automatic` sends no level: FramePilot then asks for a light one on
 * routine calls and more where the answer is shown.
 */
import type { JSX } from 'react';
import {
  AI_REASONING_EFFORTS,
  type AiLoginProviderName,
  type AiReasoningEffort,
} from '@framepilot/shared-types';
import { Select, type SelectOption } from '../../Select.js';

const AUTOMATIC = 'auto';
type EffortChoice = AiReasoningEffort | typeof AUTOMATIC;

const EFFORT_NAME: Record<AiLoginProviderName, string> = {
  'claude-agent-sdk': 'Effort',
  'openai-codex': 'Reasoning effort',
};

const EFFORT_LABEL: Record<AiReasoningEffort, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max',
};

export interface EffortPickerProps {
  readonly provider: AiLoginProviderName;
  readonly value: AiReasoningEffort | undefined;
  /** The levels the active model takes, lightest first. */
  readonly efforts: readonly AiReasoningEffort[];
  readonly onChange: (effort: AiReasoningEffort | null) => void;
  /** Called as the list opens, so the model's own levels can be read. */
  readonly onOpen: () => void;
}

export function EffortPicker({
  provider,
  value,
  efforts,
  onChange,
  onOpen,
}: EffortPickerProps): JSX.Element {
  const name = EFFORT_NAME[provider];
  const options: readonly SelectOption<EffortChoice>[] = [
    {
      value: AUTOMATIC,
      label: 'Automatic',
      hint: 'Per step',
      icon: <EffortGlyph effort={undefined} />,
    },
    ...efforts.map((effort) => ({
      value: effort,
      label: EFFORT_LABEL[effort],
      icon: <EffortGlyph effort={effort} />,
      ...(effort === 'low' ? { hint: 'Fastest' } : {}),
      ...(effort === 'max' ? { hint: 'Slowest' } : {}),
    })),
  ];
  return (
    <Select<EffortChoice>
      className="ai-effort"
      label={name}
      heading={name}
      value={value ?? AUTOMATIC}
      options={options}
      popoverPlacement="up"
      onOpen={onOpen}
      onChange={(effort) => onChange(effort === AUTOMATIC ? null : effort)}
    />
  );
}

const BAR_WIDTH = 2;
const BAR_STEP = 3.5;
const GLYPH_HEIGHT = 12;
const SHORTEST_BAR = 4;

/** Rising bars filled up to the level; Automatic fills none, because no level is set. */
function EffortGlyph({ effort }: { readonly effort: AiReasoningEffort | undefined }): JSX.Element {
  const level = effort === undefined ? 0 : AI_REASONING_EFFORTS.indexOf(effort) + 1;
  const count = AI_REASONING_EFFORTS.length;
  const width = BAR_STEP * (count - 1) + BAR_WIDTH;
  return (
    <svg
      className="ai-effort-glyph"
      width={width}
      height={GLYPH_HEIGHT}
      viewBox={`0 0 ${width} ${GLYPH_HEIGHT}`}
      aria-hidden="true"
    >
      {AI_REASONING_EFFORTS.map((name, index) => {
        const height = SHORTEST_BAR + ((GLYPH_HEIGHT - SHORTEST_BAR) * index) / (count - 1);
        return (
          <rect
            key={name}
            x={index * BAR_STEP}
            y={GLYPH_HEIGHT - height}
            width={BAR_WIDTH}
            height={height}
            rx={BAR_WIDTH / 2}
            data-filled={index < level ? '' : undefined}
          />
        );
      })}
    </svg>
  );
}
