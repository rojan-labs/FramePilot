import { CopyButton } from '@/components/CopyButton';

/** A shell command, selectable as text, with a copy key beside it. */
export function CopyCommand({
  label,
  command,
  showLabel = true,
}: {
  label: string;
  command: string;
  /** Off when the text above already says what the command is; the copy key keeps its name. */
  showLabel?: boolean;
}) {
  return (
    <div>
      {showLabel && <p className="mb-2 text-[13px] text-fg-tertiary">{label}</p>}
      {/* The row lights up while its key shows the check, so the copy reads from across the row. */}
      <div className="flex items-stretch overflow-hidden rounded-[var(--radius-md)] border border-line bg-panel/60 transition-colors duration-300 hover:border-line-strong has-[[data-copied=true]]:border-success/60 has-[[data-copied=true]]:bg-success/[0.06]">
        <code className="min-w-0 flex-1 px-4 py-3 font-mono text-[13px] leading-5 wrap-anywhere text-fg">
          <span aria-hidden className="mr-2 select-none text-fg-muted">
            $
          </span>
          {command}
        </code>
        <CopyButton
          text={command}
          label={`Copy the ${label} command`}
          caption
          className="w-12 shrink-0 border-l border-line text-[13px] font-medium text-fg-secondary hover:bg-panel hover:text-fg active:bg-panel sm:w-auto sm:px-4"
        />
      </div>
    </div>
  );
}
