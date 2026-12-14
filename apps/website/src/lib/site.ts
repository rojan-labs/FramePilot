/**
 * Single source of truth for brand and site constants. Product claims in this
 * file must stay aligned with the repository README and current shipped state.
 */

/**
 * The canonical origin. `??` is deliberately not used: a GitHub Actions `env:` entry fed from an
 * unset repository variable, and a bare `NEXT_PUBLIC_SITE_URL=` line in `.env`, both arrive as the
 * empty string rather than `undefined`, and an empty origin makes `new URL()` throw while Next
 * collects page metadata — which failed the whole static export rather than falling back.
 */
export const SITE_URL = (
  process.env.NEXT_PUBLIC_SITE_URL?.trim() || 'https://framepilot.app'
).replace(/\/$/, '');

export const GITHUB_REPO = 'rojan-labs/FramePilot';
export const GITHUB_URL = `https://github.com/${GITHUB_REPO}`;

/**
 * The repository desktop releases are published to. It is the source repository itself: that
 * repository is public, so its releases page is reachable and there is no second repository to
 * keep in step (ADR 0205 retired the releases-only one). Keep in step with the release workflow's
 * RELEASE_REPO and the feed in apps/desktop/electron-builder.yml.
 */
export const RELEASES_REPO = GITHUB_REPO;

export const site = {
  name: 'FramePilot',
  tagline: 'Your timeline, with an agent.',
  description:
    'FramePilot is a desktop video editor with an AI agent that edits your actual timeline instead of handing back a finished file. Cut by hand or describe the change you want, see exactly what moved, undo any run, and export through a render engine that checks its own output.',
  url: SITE_URL,
  ogImage: `${SITE_URL}/og.png`,
  locale: 'en_US',
  twitter: '@framepilot',
  author: 'Rojan Acharya',
  authorUrl: 'https://rojanacharya.com',
  email: 'hello@framepilot.app',
  github: GITHUB_URL,
  githubRepo: GITHUB_REPO,
  discord: 'https://discord.gg/framepilot',
  x: 'https://x.com/framepilot',
  releasesUrl: `https://github.com/${RELEASES_REPO}/releases/latest`,
} as const;

export const NAV_LINKS = [
  { label: 'Product', href: '/#features' },
  { label: 'Pricing', href: '/pricing' },
  { label: 'Docs', href: '/docs' },
  { label: 'Blog', href: '/blog' },
] as const;

export const FOOTER_SECTIONS = [
  {
    title: 'Product',
    links: [
      { label: 'Product', href: '/#features' },
      { label: 'Pricing', href: '/pricing' },
      { label: 'Download', href: '/download' },
      { label: 'Changelog', href: '/changelog' },
    ],
  },
  {
    title: 'Learn',
    links: [
      { label: 'Blog', href: '/blog' },
      { label: 'Docs', href: '/docs' },
      { label: 'Get started', href: '/docs/getting-started' },
      { label: 'Agent workflow', href: '/#editor-story' },
    ],
  },
  {
    title: 'Company',
    links: [
      { label: 'GitHub', href: GITHUB_URL },
      { label: 'Contact', href: 'mailto:hello@framepilot.app' },
      { label: 'Privacy', href: '/legal/privacy' },
      { label: 'Terms', href: '/legal/terms' },
    ],
  },
] as const;
