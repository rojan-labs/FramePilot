import { DownloadButton } from '@/components/DownloadButton';
import { Note } from '@/components/hand/Marks';
import { ScrollReveal } from '@/components/ScrollReveal';

/** The film leader: the countdown that runs before the picture starts. */
function Leader() {
  return (
    <div className="relative size-[220px] shrink-0 sm:size-[300px]" aria-hidden>
      <svg viewBox="0 0 300 300" className="size-full overflow-visible" style={{ filter: 'url(#wax)' }}>
        <g fill="none" stroke="var(--bin-wire)" strokeLinecap="round">
          <circle cx="150" cy="150" r="138" strokeWidth="3" />
          <circle cx="150" cy="150" r="112" strokeWidth="2" opacity="0.6" />
          <path d="M150 0 V300 M0 150 H300" strokeWidth="1.5" opacity="0.4" />
        </g>
      </svg>
      {/* The sweep hand. */}
      <span className="leader-sweep absolute left-1/2 top-1/2 block h-[46%] w-[3px] origin-top rounded-full bg-accent" />
      <span className="leader-count absolute inset-0 grid place-items-center font-display text-[120px] font-bold leading-none tracking-[-0.06em] text-fg sm:text-[168px]" />
    </div>
  );
}

export function FinalCta() {
  return (
    <section className="relative py-24 sm:py-32">
      <div className="container-x flex flex-col items-start gap-12 md:flex-row md:items-center md:justify-between">
        <div>
          <ScrollReveal>
            <h2 className="display-xl">Roll it.</h2>
          </ScrollReveal>
          <div className="mt-9 flex flex-wrap items-center gap-x-6 gap-y-4">
            <DownloadButton size="lg" />
            <Note className="text-[26px]" rotate={-3}>
              14 days to change your mind.
            </Note>
          </div>
        </div>
        <Leader />
      </div>
    </section>
  );
}
