'use client';

import { useEffect, useState } from 'react';
import { detectCurrentPlatform, detectMacBuild, readGpuRenderer, type DesktopPlatform } from '@/lib/platform';
import { startedPageHref } from '@/lib/download-started';
import type { BuildId } from '@/lib/releases';
import { useLatestRelease } from '@/lib/useLatestRelease';
import { Beam } from './Beam';
import { Button } from './Button';

const LABELS: Record<DesktopPlatform, string> = {
  mac: 'Download for Mac',
  windows: 'Download for Windows',
  linux: 'Download for Linux',
  other: 'Download FramePilot',
};

const DOWNLOAD_PAGE = '/download';

/**
 * Primary download CTA. Names the visitor's OS and leads to the page that saves that installer and
 * says how to open it. Linux has two packages and phones have no build, so those visitors go to the
 * download page to choose.
 */
export function DownloadButton({
  size = 'lg',
  variant = 'primary',
  className = '',
  highlight = false,
}: {
  size?: 'sm' | 'md' | 'lg';
  variant?: 'primary' | 'secondary';
  className?: string;
  /**
   * The page's one call to action: the glow breathes inside the key (Libraries.dev border beam,
   * `pulse-inner`, the author's rule for a highlighted CTA button). Use it once per page.
   */
  highlight?: boolean;
}) {
  const release = useLatestRelease();
  const [os, setOs] = useState<DesktopPlatform>('other');
  const [build, setBuild] = useState<BuildId | null>(null);

  useEffect(() => {
    const platform = detectCurrentPlatform();
    setOs(platform);
    if (platform === 'mac') setBuild(detectMacBuild(readGpuRenderer()));
    if (platform === 'windows') setBuild('windows-x64');
  }, []);

  const hasFile = build !== null && release?.builds[build] !== undefined;

  const button = (
    <Button
      href={hasFile ? startedPageHref(build) : DOWNLOAD_PAGE}
      size={size}
      variant={variant}
      className={className}
    >
      {LABELS[os]}
      <svg
        viewBox="0 0 16 16"
        width="15"
        height="15"
        aria-hidden
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="transition-transform duration-200 ease-[var(--ease-snap)] group-hover/btn:translate-y-0.5"
      >
        <path d="M8 2.5v8M4.5 7.5 8 11l3.5-3.5M3 13.5h10" />
      </svg>
    </Button>
  );

  if (!highlight) return button;
  return (
    <Beam size="pulse-inner" strength={0.75} className="inline-block rounded-[12px]">
      {button}
    </Beam>
  );
}
