# v1.0.0 release checklist

A concrete, ordered checklist for cutting **FramePilot v1.0.0** — the first
production release that closes Phase 8 of [`../../plan/PLAN.md`](../../plan/PLAN.md).

This is the **per-release working copy** of the generic
[release runbook](../runbooks/release.md). The runbook explains _how_ releases
work (SemVer, Keep a Changelog, signing); this file is the v1.0.0 gate you tick
off. Run it on the exact release commit. **Do not tag until every box is
checked** (or a box is explicitly deferred to Phase 9 with a linked plan item).

> **Why a v1 checklist?** v1.0.0 is the first build a stranger installs without
> us in the room. Reliability is the product thesis — every gate below exists so
> that a shipped edit/render is correct, reversible, and signed, not "probably
> fine."

> **Where the values come from.** Every variable, secret, certificate, and dashboard step
> this checklist asks for is listed once, with its exact name and destination, in
> [`../runbooks/shipping-setup.md`](../runbooks/shipping-setup.md). Set them there, tick
> them here.

---

## 1. Quality gates — all CI green on the release commit

See [ci-cd.md](../runbooks/ci-cd.md) for what each gate enforces.

- [ ] **TS typecheck** — `pnpm typecheck` clean.
- [ ] **TS lint** — `pnpm lint` clean.
- [ ] **Format** — `pnpm format:check` clean.
- [ ] **TS tests** — `pnpm test` green.
- [ ] **Python lint** — `pnpm engine:lint` (ruff) clean.
- [ ] **Python typecheck** — `pnpm engine:typecheck` (mypy `--strict`) clean.
- [ ] **Python tests** — `pnpm engine:test` (pytest) green.
- [ ] **Coverage** — `pnpm test:coverage` + `pnpm engine:test:cov`; reported, not
      gated on a percentage. No skipped tests without a linked issue.
- [ ] **License scan** — `pnpm license:scan` clean; dependency review done.
- [ ] **E2E** — `pnpm test:e2e` (Playwright) green for the PRD §16.1 critical
      flows.
- [ ] **Visual regression** — timeline, captions, masks, color, keyframes.
- [ ] **Render fixture project** renders **and validates** (no near-black frames,
      no audio clipping, no duration drift).

> One-shot pre-push gate: `pnpm verify` (typecheck + lint + test + engine:test).
> It does **not** cover coverage, e2e, visual, or license — run those explicitly.

---

## 2. Correctness invariants

- [ ] **Core deterministic modules meaningfully covered** (behavior + error paths,
      not a percentage): timeline operations (`packages/editor-core`), the patch
      validator, AI tool schemas / input validation (`packages/ai-sdk`,
      `engine/python/.../ai_tools`), and render validation
      (`engine/python/.../validation`).
- [ ] Every operation tests both **`apply` and `invert`** (reversibility).
- [ ] Schema is documented; any `project.fp.json` schema change ships a
      **migration**, tested round-trip on real projects
      ([../api/timeline-schema.md](../api/timeline-schema.md)).
- [ ] AI edits flow **only** through tools → patches → `validate → apply` (no raw
      `project.fp.json` mutation path exists).

---

## 3. Security

- [ ] **Security audit signed off** against
      [security-hardening.md](../runbooks/security-hardening.md): path sandbox
      (no traversal / absolute / symlink escape), agent tool sandbox (no shell /
      eval / spawn), IPC surface (closed channel set, preload-only bridge),
      Electron hardening (`contextIsolation`, `nodeIntegration:false`,
      `sandbox:true`).
- [ ] Renderer media/CSP hardening reviewed (CSP present; preview media served
      over the sandboxed protocol, not raw `file://`) — or the residual risk is
      explicitly accepted and tracked in the plan.
- [ ] No secrets, media, or renders committed; `.env` is git-ignored.
- [ ] Render jobs enforce timeout + cancellation
      (`FRAMEPILOT_RENDER_TIMEOUT_SECONDS`).

---

## 4. Desktop builds — signed, notarized, auto-update

> **External prerequisites (provision before the release):** code-signing for
> signed/notarized builds requires an **Apple Developer ID** certificate (macOS
> notarization) and a **Windows code-signing certificate**, stored as **CI
> secrets**. These are external accounts/credentials, not code — without them,
> builds are unsigned and a v1.0.0 release must not ship.

> **Unsigned release path (ADR 0204, amended by ADR 0205).** Until those certificates exist, a
> release ships unsigned, and a pushed `v*` tag produces one: the run resolves its signing mode
> from the credentials present and only forces the issue with the `unsigned: true` dispatch
> input. Before the first one:
>
> - [x] A public repository for the feed. Releases publish to **this** repository (ADR 0205).
> - [x] A token to publish with: the workflow's own `GITHUB_TOKEN`. `RELEASE_REPO_TOKEN` is
>       needed only by a fork that sets `RELEASE_REPO` to somewhere else.
> - [ ] Set the variable `CAPABILITY_PACK_ROOT_KEYS` to the **public** key JSON from
>       `framepilot-pack generate-root-key` (keep the private key offline), or
>       accept that the release can install no Capability Packs. (Pack artifacts
>       also need an Apple Team ID and an Authenticode digest, so an unsigned
>       release installs none either way: see `docs/runbooks/distribution.md` §7.)
> - [ ] Set the variable `CAPABILITY_PACK_CATALOG_URL` to the public read URL of the signed
>       catalog. It is baked into the build (`extraMetadata.framepilotCapabilityPacks`): without
>       it a packaged app has nowhere to look for a pack even with root keys aboard.
> - [ ] Set the variable `FRAMEPILOT_DODO_PRODUCT_ID` (and
>       `FRAMEPILOT_DODO_ENVIRONMENT` if not `live`). A packaged app reads it from
>       the build, not the user's environment; without it the release runs with no
>       license check, and the workflow warns.
>
> Each unsigned release:
>
> - [ ] Download the DMG **through a browser** on an Apple Silicon Mac that did not
>       build it, follow the release notes' Open Anyway steps, and confirm the app
>       and its engine start. A local build skips the quarantine check.
> - [ ] Same on Windows (SmartScreen → Run anyway) and Linux (AppImage).
> - [ ] Publish the draft. Publishing is what moves installed apps' update
>       prompt onto it; `releases/latest` ignores drafts and pre-releases.
> - [ ] On a previous install of each platform (ADR 0222), check for updates, download, restart, and
>       confirm the app comes back on the new version and says so. On macOS do it on Apple Silicon
>       and on Intel, and confirm no `.FramePilot-update` folder or "FramePilot (previous)" app is
>       left beside it. (Installs of 0.1.1 and older only open the release page.)
> - [ ] The published release still holds the names installed apps ask for:
>       `FramePilot-<version>-arm64-mac.zip`, `FramePilot-<version>-mac.zip`,
>       `SHA256SUMS-macOS-ARM64.txt`, `SHA256SUMS-macOS-X64.txt`, and the `.exe` and `.AppImage`
>       exactly as `stable.yml` and `stable-linux.yml` spell them (GitHub renames spaces).

- [ ] **The notices the installer ships are current**: `pnpm notices:check` passes (it runs in
      CI's license-scan job too). Regenerate with `pnpm notices:generate` after any change to a
      shipped dependency, and add an entry to `scripts/third-party-bundled.json` if the
      packaging step started shipping another non-npm component.
- [ ] Apple Developer ID + Windows signing certs are present as CI secrets
      (`MAC_CERT_P12`/`MAC_CERT_PASSWORD`/`CSC_NAME` + `APPLE_ID`/
      `APPLE_APP_SPECIFIC_PASSWORD`/`APPLE_TEAM_ID`; `WIN_CSC_LINK`/
      `WIN_CSC_KEY_PASSWORD` — see
      [`.github/workflows/release.yml`](../../.github/workflows/release.yml)).
- [ ] **The release was built in the mode you intended.** A tagged run no longer fails for want
      of certificates (ADR 0205) — check each job's log for
      `Building an UNSIGNED release` before publishing a release you meant to sign.
- [ ] Tag `vX.Y.Z` pushed → the **Release workflow** builds installers for
      **macOS arm64/x64, Windows, Linux** (`pnpm desktop:dist` per native
      runner: workspace build → renderer staged → PyInstaller engine frozen
      with bundled `ffprobe` → deep-signed when `CSC_NAME` is set → the
      packaged sticker set encoded and checked (`build:elements`,
      `check:elements`) → electron-builder; ADR 0062/0063/0191) and stages them
      on a **draft GitHub Release**.
- [ ] **Installer within budget**: `pnpm release:check-installer --dir
    apps/desktop/release` passes on each platform (450 MiB; no Capability
      Pack payload). The packaged stickers are 32 MiB of it: a local unsigned
      macOS arm64 DMG measured 374.0 MiB on 2026-09-26.
- [ ] **Every sticker placeable in the installer**: in the installed app,
      Elements → Stickers → **All** lists 1,595 stickers, and a sticker from
      outside the thirteen collections (search "llama") adds and exports.
- [ ] macOS build is **code-signed and notarized** (engine deep-signing is
      automatic via `scripts/sign-engine.mjs` when `CSC_NAME` is set); Windows
      build is **code-signed**.
- [ ] **Clean-machine check**: on a machine/VM with no Python, `uv`, ffmpeg, or
      ffprobe installed — import media, export, and confirm the render
      **validates** (exercises the bundled engine + vendored ffprobe).
- [ ] **sqlite-vec bundled in the packaged sidecar**: the packaged engine loads
      the native `vec0` extension — `GET /brain/visual/status` (or
      `vector_store.backend()`) reports `sqlite-vec`, **not** `brute-force` — on
      each platform's frozen build (MI2.4; the brute-force fallback is honest
      degradation, never the packaged default).
- [ ] **Auto-update channel verified**: a prior build can detect, download, and
      apply this release on each platform
      ([../architecture/desktop-shell.md](../architecture/desktop-shell.md)).
- [ ] **Smoke-test the signed build** on each platform: install → open a sample
      project → make an edit → export → the render **validates**.

---

## 5. Samples & docs

- [ ] **Sample project opens cleanly** in the editor —
      [`demo.project.fp.json`](../../packages/timeline-schema/src/__fixtures__/demo.project.fp.json)
      loads and validates against the current schema (see
      [`examples/README.md`](../../examples/README.md)).
- [ ] **Docs reviewed** and reflect shipped behavior — including the
      [onboarding guide](./onboarding.md) (commands match the current root +
      app `package.json` scripts). Run the `update-docs` skill.
- [ ] README ↔ docs cross-links valid; [docs/README.md](../README.md) indexes the
      new guides.

---

## 6. Release mechanics

- [ ] **`CHANGELOG.md` finalized**: the `[Unreleased]` section is promoted to a
      dated `[1.0.0] - YYYY-MM-DD` section (Keep a Changelog).
- [ ] **`.github/release-notes/v<version>.md` is on the tagged commit**, written for users: the app shows
      this file to everyone it offers the update to, and reads it at the tag (ADR 0222).
- [ ] **Version bumped** to `1.0.0` (SemVer; package version(s) updated).
- [ ] [`../../plan/PLAN.md`](../../plan/PLAN.md) and
      [`../reports/STATUS.md`](../reports/STATUS.md) updated; Phase 8 release
      items checked off.
- [ ] **Tag the release** `v1.0.0` and attach the signed artifacts.

---

## Sign-off

| Role        | Name | Date |
| ----------- | ---- | ---- |
| Engineering |      |      |
| Security    |      |      |
| Docs        |      |      |

Anything deferred from this list must be a linked, dated item in
[`../../plan/PLAN.md`](../../plan/PLAN.md) (Phase 8 or Phase 9), never a silent
gap.
