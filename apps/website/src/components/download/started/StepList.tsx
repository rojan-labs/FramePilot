'use client';

import { Circle, Note } from '@/components/hand/Marks';
import { CopyCommand } from '@/components/download/CopyCommand';
import type { InstallSteps, RichText } from '@/lib/download-started';
import type { StepIndex } from '@/lib/walkthrough';

function Detail({ text }: { text: RichText }) {
  return text.map((part, index) => {
    if (typeof part === 'string') return part;
    if ('label' in part) {
      return (
        <span key={index} className="whitespace-nowrap text-fg">
          {part.label}
        </span>
      );
    }
    return (
      <code key={index} className="font-mono text-[12.5px] text-fg">
        {part.code}
      </code>
    );
  });
}

/**
 * The three steps. The one the walkthrough is showing is in full ink with its number circled;
 * choosing another one takes the walkthrough there.
 */
export function StepList({ steps, active, onShow }: { steps: InstallSteps; active: StepIndex; onShow: (step: StepIndex) => void }) {
  return (
    <ol className="flex flex-col gap-7">
      {steps.map((step, index) => {
        const number = index as StepIndex;
        const current = number === active;
        return (
          <li key={step.title} className="relative grid grid-cols-[34px_minmax(0,1fr)] gap-x-4" aria-current={current ? 'step' : undefined}>
            <span className="relative -mt-1 grid h-9 place-items-center">
              <Note
                rotate={-4}
                className="text-[31px] transition-opacity duration-300"
                style={{ opacity: current ? 1 : 0.85, color: current ? undefined : 'var(--color-fg-secondary)' }}
              >
                {index + 1}
              </Note>
              {current && <Circle eager weight={6} className="absolute -inset-x-1.5 -inset-y-1 h-[calc(100%+8px)] w-[calc(100%+12px)]" />}
            </span>
            <div className="min-w-0">
              <h2 className="font-sans text-[17px] leading-7 font-medium tracking-[-0.01em]">
                {/* The press target covers the whole step; the copy key below sits above it. */}
                <button
                  type="button"
                  onClick={() => onShow(number)}
                  onFocus={(event) => {
                    if (event.currentTarget.matches(':focus-visible')) onShow(number);
                  }}
                  className={`text-left transition-colors duration-200 before:absolute before:-inset-x-2 before:-inset-y-2.5 hover:text-fg ${current ? 'text-fg' : 'text-fg-secondary'}`}
                >
                  {step.title}
                </button>
              </h2>
              {step.detail && (
                <p className="mt-0.5 max-w-[44ch] text-[14.5px] leading-6 text-fg-secondary">
                  <Detail text={step.detail} />
                </p>
              )}
              {step.command && (
                <div className="relative mt-2.5 max-w-[480px]">
                  <CopyCommand label={step.title} command={step.command} showLabel={false} />
                </div>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
