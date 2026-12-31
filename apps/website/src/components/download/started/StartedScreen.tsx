'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type Ref } from 'react';
import { LogoMark } from '@/components/Logo';
import { claimDownload, installSteps, parseBuildId, resolveStarted } from '@/lib/download-started';
import { detectCurrentPlatform, type DesktopPlatform } from '@/lib/platform';
import { formatSize, RELEASES_PAGE_URL, type BuildId, type ReleaseAsset } from '@/lib/releases';
import { useReleaseStatus } from '@/lib/useLatestRelease';
import { walkthroughBeats, walkthroughKind } from '@/lib/walkthrough';
import { FileName } from './FileName';
import { StepList } from './StepList';
import { useWalkthrough } from './useWalkthrough';
import { Walkthrough } from './Walkthrough';

/** `&preview=1` opens the page without saving 400 MB; `&beat=drag` stands on one beat. Dev only. */
const IS_DEVELOPMENT = process.env.NODE_ENV !== 'production';

/** The page's frame: steps on the left, the bench with the drawn desktop on the right. */
export function StartedLayout({ children, stage, stageRef }: { children?: ReactNode; stage?: ReactNode; stageRef?: Ref<HTMLDivElement> }) {
  return (
    <section className="started-split pb-16 min-[900px]:pb-0">
      <div className="flex flex-col justify-center py-10 sm:py-14">
        <div className="reveal">
          <LogoMark size={52} className="shadow-[var(--shadow-object)]" />
          <h1 className="display-md mt-7 max-w-[14ch]">Open FramePilot in 3 steps</h1>
        </div>
        {children}
      </div>
      <div
        ref={stageRef}
        className="started-bench relative aspect-[44/46] min-w-0 min-[640px]:aspect-[16/11] overflow-hidden rounded-[var(--radius-xl)] bg-panel min-[900px]:my-4 min-[900px]:aspect-auto min-[900px]:min-h-[600px] min-[900px]:rounded-r-none"
      >
        {stage}
      </div>
    </section>
  );
}

function FileLine({ asset }: { asset: ReleaseAsset }) {
  const size = formatSize(asset.size);
  return (
    <div className="text-[14.5px] leading-6 text-fg-secondary">
      <p className="flex min-w-0 text-fg">
        <FileName name={asset.name} className="font-mono text-[13px]" />
        {size && <span className="shrink-0 whitespace-pre font-mono text-[13px]">, {size}</span>}
      </p>
      <p className="mt-0.5 max-w-[44ch]">
        About a minute on fast internet, a few minutes on slower connections. Your browser shows the progress.
      </p>
    </div>
  );
}

function NoFile({ pageUrl }: { pageUrl: string }) {
  return (
    <p className="max-w-[44ch] text-[14.5px] leading-6 text-fg-secondary">
      There is no file for this link in the latest release. Get the installer from the{' '}
      <a href={pageUrl} target="_blank" rel="noopener noreferrer" className="link-mark">
        releases page
      </a>
      , then:
    </p>
  );
}

function TryAgain({ asset }: { asset: ReleaseAsset }) {
  return (
    <p className="mt-9 text-[14px] text-fg-secondary">
      Not working?{' '}
      <a href={asset.url} download={asset.name} className="link-mark">
        Try again
      </a>{' '}
      or{' '}
      <Link href="/download" className="link-mark whitespace-nowrap">
        pick another build
      </Link>
      .
    </p>
  );
}

/**
 * Saves the installer once for this visit. It waits for the release to settle so that a release
 * published after the last deploy is the one that is saved. The response is an attachment, so
 * assigning its address leaves this page where it is.
 */
function useStartDownload(build: BuildId | null, asset: ReleaseAsset | null, ready: boolean) {
  useEffect(() => {
    if (!ready || !build || !asset) return;
    if (claimDownload(window.history, build)) window.location.assign(asset.url);
  }, [ready, build, asset]);
}

export function StartedScreen() {
  const params = useSearchParams();
  const requested = parseBuildId(params.get('build'));
  const preview = IS_DEVELOPMENT && params.has('preview');
  const { release, settled } = useReleaseStatus();

  const [platform, setPlatform] = useState<DesktopPlatform>('mac');
  useEffect(() => setPlatform(detectCurrentPlatform()), []);

  const { build, asset } = resolveStarted(release, requested, platform);
  useStartDownload(requested, asset, settled && !preview);

  const kind = walkthroughKind(build);
  // Keyed by kind: another system's walkthrough is another show, not a jump within this one.
  return <StartedShow key={kind} build={build} asset={asset} pageUrl={release?.pageUrl ?? RELEASES_PAGE_URL} held={IS_DEVELOPMENT ? params.get('beat') : null} />;
}

function StartedShow({ build, asset, pageUrl, held }: { build: BuildId; asset: ReleaseAsset | null; pageUrl: string; held: string | null }) {
  const stageRef = useRef<HTMLDivElement>(null);
  const beats = walkthroughBeats(walkthroughKind(build));
  const { beat, showStep } = useWalkthrough(beats, stageRef, held);
  const steps = useMemo(() => installSteps(build, asset?.name), [build, asset?.name]);

  return (
    <StartedLayout
      stageRef={stageRef}
      stage={<Walkthrough beat={beat} build={build} fileName={asset?.name} size={formatSize(asset?.size ?? 0)} />}
    >
      <div className="reveal mt-5" style={{ '--i': 1 } as CSSProperties}>
        {asset ? <FileLine asset={asset} /> : <NoFile pageUrl={pageUrl} />}
      </div>
      <div className="reveal mt-10" style={{ '--i': 2 } as CSSProperties}>
        <StepList steps={steps} active={beat.step} onShow={showStep} />
        {asset && <TryAgain asset={asset} />}
      </div>
    </StartedLayout>
  );
}
