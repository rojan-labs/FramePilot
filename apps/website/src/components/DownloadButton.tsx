'use client';

import { useEffect, useState } from 'react';
import { site } from '@/lib/site';
import { detectCurrentPlatform, type DesktopPlatform } from '@/lib/platform';
import { Button } from './Button';

const LABELS: Record<DesktopPlatform, string> = {
  mac: 'Download for Mac',
  windows: 'Download for Windows',
  linux: 'Download for Linux',
  other: 'Download FramePilot',
};

/** Primary download CTA. Names the visitor's OS and resolves to the latest release. */
export function DownloadButton({
  size = 'lg',
  variant = 'primary',
  className = '',
}: {
  size?: 'sm' | 'md' | 'lg';
  variant?: 'primary' | 'secondary';
  className?: string;
}) {
  const [os, setOs] = useState<DesktopPlatform>('other');
  useEffect(() => setOs(detectCurrentPlatform()), []);

  return (
    <Button href={site.releasesUrl} external size={size} variant={variant} className={className}>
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
}
