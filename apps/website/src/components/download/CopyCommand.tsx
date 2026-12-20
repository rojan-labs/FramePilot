import { CopyButton } from '@/components/CopyButton';

/** A shell command, selectable as text, with a copy key beside it. */
export function CopyCommand({ label, command }: { label: string; command: string }) {
  return (
    <div>
      <p className="text-[13px] text-fg-tertiary">{label}</p>
      <div className="mt-2 flex items-stretch overflow-hidden rounded-[var(--radius-md)] border border-line bg-panel/60 transition-colors duration-200 hover:border-line-strong">
        <code className="min-w-0 flex-1 px-4 py-3 font-mono text-[13px] leading-5 break-all text-fg">
          <span aria-hidden className="mr-2 select-none text-fg-muted">
            $
          </span>
          {command}
        </code>
        <CopyButton
          text={command}
          label={`Copy the ${label} command`}
          className="w-12 shrink-0 border-l border-line text-fg-secondary transition-colors duration-150 hover:bg-panel hover:text-fg"
        />
      </div>
    </div>
  );
}
