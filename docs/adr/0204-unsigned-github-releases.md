# ADR 0204 — First releases ship unsigned from a public GitHub releases repo

- **Status:** Accepted; points 1 and 2 amended by
  [ADR 0205](./0205-releases-ship-from-this-repository.md) on 2026-12-13, which made the source
  repository public and retired the separate releases repository; point 3 amended by
  [ADR 0222](./0222-in-app-updates.md) on 2026-12-31, which downloads and installs updates inside
  the app. The decision below is kept as it was written.
- **Date:** 2026-11-05
- **Amends:** the v1 release checklist's "signed and notarized, or do not ship" gate
  (`docs/guides/release-checklist-v1.md` §4).
- **Decided by:** maintainer, 2026-11-05: "I don't have any Apple Developer key, so I'll be
  launching normal install from my GitHub", with a separate releases-only repository.

## Context

The release workflow refused to build a tagged release without an Apple Developer ID,
notarization credentials and a Windows Authenticode certificate. The maintainer has none of them
and wants to ship anyway. The source repository is private, so its releases page, and any update
feed hosted there, is unreachable for users. The old feed pointed at
`updates.framepilot.ai`, a host nothing published to.

The app's update check only logged its result: an installed copy never told its user about a new
version. On macOS an in-place update would fail regardless, because Squirrel.Mac only installs
an update into a Developer-ID-signed app.

## Decision

1. **`unsigned` release input.** A tagged run with `unsigned: true` builds without signing
   secrets. The macOS app is **ad-hoc signed** (`mac.identity: "-"`), because Apple Silicon kills
   code whose signature the packaging step invalidated, and the workflow verifies that seal with
   `codesign --verify --deep --strict`. Notarization is skipped (no credentials). The existing
   entitlements already carry `disable-library-validation`, which ad-hoc signing under the
   hardened runtime requires. Without the input, a tag still requires full signing.
2. **Public releases repo.** Draft releases go to `RELEASE_REPO` (default
   `rojan-labs/framepilot-releases`). The feed is the generic provider at
   `https://github.com/<RELEASE_REPO>/releases/latest/download`. GitHub resolves that to the
   newest _published_ release, so publishing the draft is the moment installed apps see it.
   No API token and no API rate limit are involved on the client.
3. **Notify and link, never install.** On every platform the app shows "FramePilot X is
   available" with a Download button that opens the release page. The page is derived from the
   feed URL baked into the build, and only an `https://github.com/<owner>/<repo>/releases/latest`
   page is opened. One flow everywhere is simpler than auto-installing on Windows/Linux and
   linking on macOS.
4. **The tag is the version.** The workflow passes the tag as `extraMetadata.version`; the
   package manifests stay `0.0.0`.

5. **Licensing is baked into the build.** The packaged app read its Dodo product id from the
   user's environment, so every install ran with the paywall off, and honoured
   `FRAMEPILOT_LICENSE_DEV_BYPASS`, so anyone could turn it off. A packaged build now reads the
   id from its own `package.json` (`extraMetadata.framepilotLicense`, from the repository
   variable `FRAMEPILOT_DODO_PRODUCT_ID`) and ignores both variables. Dev builds still use the
   environment.

## Consequences

- Users confirm the first launch once (macOS: Privacy & Security → Open Anyway; Windows:
  SmartScreen → Run anyway). The release notes (`.github/release-notes-unsigned.md`) and the
  website download page say how.
- Updates are a manual download and reinstall.
- The two macOS runners both write `stable-mac.yml`, and the later upload wins. Each feed has the
  same version, which is all the notify-only flow reads, so this is harmless until in-place
  updates return.
- **Reversal:** when signing certificates exist, run the release without `unsigned`. The
  signed-build checks still run. Restore in-place install by setting `autoDownload` and calling
  `quitAndInstall` after the user accepts, and drop the notice's release-page link.
