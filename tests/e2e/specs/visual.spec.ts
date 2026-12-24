/**
 * Visual regression for the key editor surfaces reachable in the browser build:
 * the timeline, the captions panel, the color panel, the keyframe/inspector
 * panel, and the AI panel. (PRD §16 — visual regression tests.)
 *
 * Stability contract:
 *  - Viewport is pinned to 1280x800 (playwright.config.ts) and the app honours
 *    `prefers-reduced-motion: reduce` (set via `use.reducedMotion`), so CSS
 *    animations/transitions are disabled for deterministic frames.
 *  - We screenshot specific panels (not the whole page) to avoid coupling to the
 *    program monitor, whose `<video>` element renders no real media in-browser.
 *  - Per-pixel tolerance is configured globally (maxDiffPixelRatio) so a couple
 *    of anti-aliased pixels don't flake the suite.
 *
 * IMPORTANT — baselines are ENVIRONMENT-SENSITIVE. Font rendering and sub-pixel
 * AA differ by platform. CI runs this suite on macOS against the committed macOS
 * goldens. Regenerate only after reviewing an intentional product change:
 *
 *     pnpm --filter @framepilot/e2e exec playwright test visual --update-snapshots
 *
 * Commit the reviewed `*-snapshots/` PNGs with the product change.
 *
 * Deterministic, offline, no engine.
 */
import { test, expect } from '@playwright/test';
import { openEditor, selectClip } from './helpers.js';

async function selectAiMode(page: import('@playwright/test').Page, mode: 'Edit'): Promise<void> {
  await page.getByRole('button', { name: 'AI mode' }).click();
  await page.getByRole('menuitem', { name: new RegExp(`^${mode}\\b`) }).click();
}

// Tagged `@visual` so the default CI smoke run (`pnpm test:e2e` →
// `playwright test --grep-invert @visual`) skips these platform-specific
// screenshot comparisons, while `pnpm --filter @framepilot/e2e test:visual`
// runs them on the platform whose baselines are committed.
test.describe('visual regression @visual', () => {
  test('timeline surface', async ({ page }) => {
    await openEditor(page);
    await selectClip(page, 'clip_intro');
    // Park the pointer off the timeline before the shot, the way the captions
    // test does. `selectClip` clicks, which leaves the cursor on the clip — so the
    // baseline was capturing that clip's hover state (trim grips, hover lift, the
    // lane's on-cut transition affordance) on top of the selection it means to
    // show. Resting state is both what this baseline is for and the frame that
    // does not shift when hover styling is tuned.
    await page.mouse.move(10, 10);
    await expect(page.getByRole('region', { name: 'timeline' })).toHaveScreenshot('timeline.png');
  });

  test('captions panel', async ({ page }) => {
    await openEditor(page);
    await page.getByRole('tab', { name: 'Captions' }).click();
    await page.mouse.move(640, 400);
    await expect(page.getByRole('tooltip')).toHaveCount(0);
    await expect(page.locator('.caption-workspace-host')).toHaveScreenshot('captions-panel.png');
  });

  // The inner inspector panels are `<div aria-label="…">` (not landmark
  // `<section>`s), so they have no implicit `region` role; `getByLabel` matches
  // the aria-label directly. `.first()` guards against a label also appearing on
  // a nested control input within the same subtree.
  test('color panel (inspector, clip selected)', async ({ page }) => {
    await openEditor(page);
    await selectClip(page, 'clip_intro');
    await page.getByRole('tab', { name: 'Inspector' }).click();
    await page.getByRole('tab', { name: 'Color', exact: true }).click();
    await expect(page.getByLabel('color', { exact: true }).first()).toHaveScreenshot(
      'color-panel.png',
    );
  });

  test('keyframe / transform inspector panel (clip selected)', async ({ page }) => {
    await openEditor(page);
    await selectClip(page, 'clip_intro');
    await page.getByRole('tab', { name: 'Inspector' }).click();
    await expect(page.getByLabel('transform', { exact: true }).first()).toHaveScreenshot(
      'keyframe-panel.png',
    );
  });

  test('mask inspector panel (clip selected)', async ({ page }) => {
    // The Mask tab outgrew the pinned 800 px window once track mattes, background removal
    // and tracking rows landed. An element screenshot of a panel taller than the window
    // captures the Inspector's status bar drawn over it and black past the window edge, so
    // this one test gets a window tall enough for the whole panel to be on screen.
    await page.setViewportSize({ width: 1280, height: 1200 });
    await openEditor(page);
    await selectClip(page, 'clip_intro');
    await page.getByRole('tab', { name: 'Inspector' }).click();
    await page.getByRole('tab', { name: 'Mask', exact: true }).click();
    const maskPanel = page.getByLabel('mask', { exact: true }).first();
    await maskPanel.locator('summary').click();
    await expect(maskPanel).toHaveScreenshot('mask-panel.png');
  });

  test('AI sidebar (idle)', async ({ page }) => {
    await openEditor(page);
    await page.getByRole('tab', { name: 'AI' }).click();
    await expect(page.getByRole('region', { name: 'ai assistant' })).toHaveScreenshot(
      'ai-sidebar.png',
    );
  });

  test('AI sidebar (streamed edit diff)', async ({ page }) => {
    // The offline-mock tip is hidden while a run is live and shown once it settles, so this
    // frame depended on whether the mock run had finished when the shot was taken: it passed
    // on a loaded machine and failed on a quiet one. The idle test above covers the tip.
    await page.addInitScript(() => {
      window.localStorage.setItem(
        'framepilot.ai.dismissedNudges',
        JSON.stringify(['offline-mock']),
      );
    });
    await openEditor(page);
    await page.getByRole('tab', { name: 'AI' }).click();
    await selectAiMode(page, 'Edit');
    await page.getByLabel('Message FramePilot').fill('tighten the intro');
    await page.getByLabel('Send').click();
    // Wait for the streamed diff card so the frame is stable before snapshotting.
    await expect(page.locator('.ai-event--diff')).toBeVisible();
    await expect(page.getByRole('region', { name: 'ai assistant' })).toHaveScreenshot(
      'ai-sidebar-streamed.png',
    );
  });
});
