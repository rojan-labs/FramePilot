'use client';

import { useEffect, useState } from 'react';
import { site } from '@/lib/site';
import { detectCurrentPlatform, type DesktopPlatform } from '@/lib/platform';
import { Circle, Note } from './hand/Marks';

const PLATFORMS = [
  { id: 'mac', name: 'macOS', note: 'Apple Silicon and Intel', file: '.dmg' },
  { id: 'windows', name: 'Windows', note: '10 and 11, x64', file: '.exe' },
  { id: 'linux', name: 'Linux', note: 'AppImage, x64', file: '.AppImage' },
] as const;

/**
 * Three builds, set as three lines of type. The visitor's own platform gets
 * circled; phones and tablets match nothing, because there is no build for them.
 */
export function DownloadOptions() {
  const [os, setOs] = useState<DesktopPlatform>('other');
  useEffect(() => setOs(detectCurrentPlatform()), []);

  return (
    <ul className="border-b border-line">
      {PLATFORMS.map((platform) => {
        const mine = platform.id === os;
        return (
          <li key={platform.id} className="border-t border-line">
            <a
              href={site.releasesUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="group flex items-center justify-between gap-6 py-6 sm:py-8"
            >
              <span className="relative">
                <span className="display-lg block transition-transform duration-300 ease-[var(--ease-snap)] group-hover:translate-x-2">
                  {platform.name}
                </span>
                {mine && (
                  <>
                    <Circle eager delay={0.3} className="absolute -inset-x-[7%] -inset-y-[16%] h-[132%] w-[114%]" />
                    <span className="absolute -top-5 left-full ml-3 hidden sm:block">
                      <Note className="text-[24px]" rotate={-6}>
                        that&rsquo;s you
                      </Note>
                    </span>
                  </>
                )}
              </span>
              <span className="flex shrink-0 items-center gap-5 text-right">
                <span className="hidden text-[13px] text-fg-tertiary sm:block">{platform.note}</span>
                <span className="flex items-center gap-2 font-mono text-[13px] text-fg">
                  {platform.file}
                  <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="transition-transform duration-200 ease-[var(--ease-snap)] group-hover:translate-y-1">
                    <path d="M8 2.5v8M4.5 7.5 8 11l3.5-3.5M3 13.5h10" />
                  </svg>
                </span>
              </span>
            </a>
          </li>
        );
      })}
    </ul>
  );
}
