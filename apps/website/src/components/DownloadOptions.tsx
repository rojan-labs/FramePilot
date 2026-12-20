'use client';

import Link from 'next/link';
import { useEffect, useState, type ReactNode } from 'react';
import { SITE_URL } from '@/lib/site';
import { detectCurrentPlatform, type DesktopPlatform } from '@/lib/platform';
import { buildHref, formatSize, RELEASES_PAGE_URL, type BuildId, type LatestRelease } from '@/lib/releases';
import { useLatestRelease } from '@/lib/useLatestRelease';
import { BuildCard } from './download/BuildCard';
import { CopyCommand } from './download/CopyCommand';
import { PlatformIcon, type PlatformGlyph } from './PlatformIcon';
import { Circle, Note } from './hand/Marks';

const INSTALL_SH = `curl -fsSL ${SITE_URL}/install.sh | sh`;
const INSTALL_PS1 = `irm ${SITE_URL}/install.ps1 | iex`;

/** The line under a build's name: file type, architecture, size. */
function detailFor(release: LatestRelease | null, id: BuildId, parts: string[]): string {
  const size = formatSize(release?.builds[id]?.size ?? 0);
  return [...parts, ...(size ? [size] : [])].join(' · ');
}

function Card({
  release,
  id,
  title,
  parts,
  recommended = false,
}: {
  release: LatestRelease | null;
  id: BuildId;
  title: string;
  parts: string[];
  recommended?: boolean;
}) {
  return (
    <BuildCard
      recommended={recommended}
      title={title}
      detail={detailFor(release, id, parts)}
      href={buildHref(release, id)}
      fileName={release?.builds[id]?.name}
    />
  );
}

/**
 * A platform's heading. The visitor's own platform is circled in grease pencil; phones and
 * tablets match nothing, because there is no build for them.
 */
function Section({
  glyph,
  title,
  mine = false,
  children,
}: {
  glyph: PlatformGlyph;
  title: string;
  mine?: boolean;
  children: ReactNode;
}) {
  return (
    <section aria-labelledby={`download-${glyph}`}>
      <h2
        id={`download-${glyph}`}
        className="flex items-center gap-3 border-b border-line pb-3 font-sans text-[19px] font-medium tracking-[-0.01em] text-fg"
      >
        <PlatformIcon platform={glyph} size={19} className="text-fg-secondary" />
        <span className="relative">
          {title}
          {mine && (
            <>
              <Circle eager delay={0.3} className="absolute -inset-x-[16%] -inset-y-[36%] h-[172%] w-[132%]" />
              <span className="absolute -top-3 left-full ml-5 hidden sm:block">
                <Note className="text-[21px]" rotate={-5}>
                  that&rsquo;s you
                </Note>
              </span>
            </>
          )}
        </span>
      </h2>
      <div className="mt-4">{children}</div>
    </section>
  );
}

function Aside({ children }: { children: ReactNode }) {
  return <p className="mt-3 max-w-[68ch] text-[13.5px] leading-6 text-fg-tertiary">{children}</p>;
}

/**
 * Every desktop build, as direct downloads. Each card links the installer file itself, so the
 * visitor never lands on GitHub; the release snapshot refreshes from the GitHub API on load.
 */
export function DownloadOptions() {
  const release = useLatestRelease();
  const [os, setOs] = useState<DesktopPlatform>('other');
  useEffect(() => setOs(detectCurrentPlatform()), []);

  const intel = release?.builds['mac-x64'];

  return (
    <div className="flex flex-col gap-14">
      <Section glyph="mac" title="macOS" mine={os === 'mac'}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Card release={release} id="mac-arm64" title="Apple Silicon" parts={['.dmg', 'arm64']} recommended={os === 'mac'} />
        </div>
        <Aside>
          On an Intel Mac?{' '}
          <a href={buildHref(release, 'mac-x64')} download={intel?.name} className="link-mark">
            Download the Intel build
          </a>
          . The first time you open it, macOS asks once because the app is not notarized yet: System
          Settings, Privacy &amp; Security, <span className="text-fg">Open Anyway</span>.
        </Aside>
      </Section>

      <Section glyph="windows" title="Windows" mine={os === 'windows'}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Card release={release} id="windows-x64" title="Windows 10, 11" parts={['.exe', 'x64']} recommended={os === 'windows'} />
        </div>
        <Aside>
          If SmartScreen stops the installer, choose <span className="text-fg">More info</span>, then{' '}
          <span className="text-fg">Run anyway</span>. The app is not code-signed yet.
        </Aside>
      </Section>

      <Section glyph="linux" title="Linux" mine={os === 'linux'}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Card release={release} id="linux-deb" title="Ubuntu, Debian" parts={['.deb', 'x86_64']} />
          <Card release={release} id="linux-appimage" title="AppImage" parts={['x86_64']} recommended={os === 'linux'} />
        </div>
        <Aside>
          The AppImage needs FUSE 2. On Ubuntu 24.04 and later: <code className="font-mono text-[12.5px] text-fg">sudo apt install libfuse2t64</code>.
        </Aside>
      </Section>

      <Section glyph="terminal" title="Terminal">
        <div className="flex max-w-[640px] flex-col gap-5">
          <CopyCommand label="macOS and Linux" command={INSTALL_SH} />
          <CopyCommand label="Windows PowerShell" command={INSTALL_PS1} />
        </div>
        <Aside>
          The script picks the build for your machine, checks it against the release&rsquo;s SHA-256 sums,
          and installs it.
        </Aside>
      </Section>

      <p className="text-center text-[13.5px] text-fg-tertiary">
        {release ? (
          <>
            You are getting{' '}
            <Link href="/changelog" className="link-mark">
              FramePilot {release.tag}
            </Link>
            . Checksums and older builds are on the{' '}
          </>
        ) : (
          'Every build is on the '
        )}
        <a href={release?.pageUrl ?? RELEASES_PAGE_URL} target="_blank" rel="noopener noreferrer" className="link-mark">
          releases page
        </a>
        .
      </p>
    </div>
  );
}
