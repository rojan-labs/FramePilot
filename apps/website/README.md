# @framepilot/website

The FramePilot marketing site. A statically exported Next.js App Router application for the landing page, pricing and Dodo Payments checkout, markdown blog, downloads, docs, changelog, and legal pages.

The site is built on one idea: **it is an editor's bench**. Type is set in ink, the things on the bench (the editor window, a receipt, a ticket, a strip of film, a wire bin) are objects with weight, and orange is a grease pencil that marks, circles and underlines. See **ADR 0054** for the orange brand, **ADR 0036** for the original architecture, and **[docs/guides/website-and-licensing.md](../../docs/guides/website-and-licensing.md)** for setup, environment variables, and the license flow.

## Commands

```bash
pnpm --filter @framepilot/website dev
pnpm --filter @framepilot/website build
pnpm --filter @framepilot/website generate:og
pnpm --filter @framepilot/website fetch:pricing
pnpm --filter @framepilot/website test
pnpm --filter @framepilot/website lint
pnpm --filter @framepilot/website typecheck
```

The development server uses port `4321`. The production build is statically exported to `./out`.

## Structure

```text
src/app/          App Router routes and global marketing design system
src/components/   Shared navigation, footer, product artifacts, pricing, downloads, sections
src/content/      Product capability and FAQ copy kept aligned with current repository behavior
src/lib/          Site config, SEO, pricing, Dodo checkout, blog and markdown utilities
content/blog/     Frontmatter-driven Markdown posts
scripts/          OG/icon generation and live pricing refresh
public/           Generated OG assets, icons, manifest, and public brand assets
```

## Design rules

### The material

- **Tokens live in `src/app/globals.css`.** Both themes share the token names; `data-theme` on `<html>` is stamped by the boot script in `src/lib/theme.ts` before first paint. Never hard-code a page colour.
- **Orange is the grease pencil.** It draws marks (`src/components/hand/Marks.tsx`: `Underline`, `Circle`, `Arrow`, `Cross`, `Strike`, `Tick`), writes margin notes (`Note`), and is the playhead. It is never a fill for a button or a panel. Buttons are ink.
- **Handwriting is decoration.** `Note` is always `aria-hidden`; the set type carries the meaning. Use it sparingly, a few words at a time.
- **Paper stays paper.** The ticket and the receipt use `.on-paper`, which re-scopes the light tokens so they stay light in the dark theme.
- **Few words.** A heading, one sentence, an object that shows it. If a section needs a paragraph, the object is wrong.
- **No long dashes** in copy or content.

### What not to do

- No card grids, no icon-plus-three-lines feature rows, no gradient blobs, no glass panels.
- Do not add a border for visual interest. Lists, tables, code and editor chrome earn hairlines; sections separate with space.
- Do not describe a capability the app does not ship. Claims must match the repository README.

### The interactive pieces

- **Hero editor** (`src/components/home/EditorStage.tsx`). A fixed 1120px design box scaled to its column and tilted in real 3D. What each prompt does to the timeline is a pure model in `stage-model.ts` with unit tests; the component only draws it.
- **The bin** (`src/components/home/BinScene.tsx`). A real rigid-body simulation (matter-js, loaded on demand). Layout and the launch velocity are pure functions in `bin-geometry.ts` with unit tests. The simulation runs only near the viewport.
- **The receipt** (`src/components/home/Receipt.tsx`). The undo keys work from the page and from the keyboard while the receipt is on screen.
- **Competitor tiles** (`src/components/home/ToolTiles.tsx`) are stand-ins. No real third-party logo is shipped.

### Motion

- Everything honours `prefers-reduced-motion`: the hero shows a finished edit, the bin is settled before first paint, marks are drawn without animation.
- Reveals carry `data-reveal`, which a `<noscript>` rule forces open.


## Adding a blog post

Create `content/blog/<slug>.mdx` with frontmatter:

```md
---
title: '…'
description: '…'
date: '2026-07-01'
author: 'Your Name'
tags: ['editing']
keywords: ['…']
---

Markdown body…
```

The post is picked up by `/blog`, the sitemap, and the RSS feed.

## Verification

Before merging website changes, run at minimum:

```bash
pnpm --filter @framepilot/website typecheck
pnpm --filter @framepilot/website lint
pnpm --filter @framepilot/website test
pnpm --filter @framepilot/website build
```

Use the repository-level verification and CI gates when the change is part of a pull request.

## Footage

`public/hero/` holds the real footage on the home page: Pexels clips
[6878209](https://www.pexels.com/video/a-man-sitting-and-talking-with-a-microphone-6878209/)
(camera A) and [6878208](https://www.pexels.com/video/a-man-talking-in-microphone-6878208/)
(camera B) by cottonbro studio, used under the [Pexels license](https://www.pexels.com/license/)
(free for commercial use, no attribution required). They are re-encoded for the web: a
12 s muted 720p loop for the hero monitor, bin posters, a one-frame-per-second filmstrip
sprite of camera A's first 24 s, and eight stills for the film strip.
