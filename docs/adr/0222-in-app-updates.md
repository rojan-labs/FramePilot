# ADR 0222: Updates download and install inside the app

- **Status:** Accepted
- **Date:** 2026-12-31
- **Amends:** [ADR 0204](./0204-unsigned-github-releases.md), point 3 ("notify and link, never install").
- **Builds on:** [ADR 0205](./0205-releases-ship-from-this-repository.md) (one public feed, unsigned builds).
- **Decided by:** maintainer, 2026-12-31: download, install and restart from inside the app, with the IPC
  this needs.

## Context

A new version meant a dialog at launch, a browser, a 400 MB file, and a reinstall by hand. Builds are
unsigned, and the macOS half of electron-updater hands the install to Squirrel.Mac, which only installs
into an app signed with a Developer ID. That is why ADR 0204 linked to the release page instead.

## Decision

1. **The user starts everything that costs something.** The app checks the feed 15 s after launch, every 4
   hours, and on request. It never downloads by itself. Quitting never installs either: only "restart to
   update" does. A failed automatic check is silent and keeps an offer already on screen.
2. **Windows (NSIS) and Linux AppImage use electron-updater**: its download, its SHA-512 check against the
   feed, its installer.
3. **macOS uses our own download and swap** (`mac-backend.ts`, `mac-swap.ts`).
   - Only the _version_ comes from the feed. Both macOS runners upload `stable-mac.yml` and the later one
     wins, so its file list may name the other architecture. The address is built from the packaged feed
     URL, the version and the architecture.
   - The zip is staged in `.FramePilot-update/` beside the installed app. Same volume, so the swap is two
     renames and never a copy that can stop half way.
   - Before an update counts as ready, its SHA-256 matches the release's `SHA256SUMS-macOS-*.txt`,
     `codesign --verify --deep --strict` passes, and its bundle id and version are the expected ones. The
     last three run again after a relaunch and again just before quitting. Any failure deletes the staging folder.
   - A `/bin/sh` script outlives the app: wait for it to exit, rename the old app to "FramePilot
     (previous).app", rename the new one into place, open it, delete the old one. If a rename fails, the old
     app is put back and opened, unless something else took its place. Paths are arguments, never script text. The backup is visible on purpose:
     after a power cut between the renames it is the only copy, and the user must be able to find it.
4. **The installer starts at `will-quit`, not at the click.** Quitting can be refused (the background
   removal prompt). An installer started at the click would run against an app still in use. By `will-quit`
   the exit is certain and exports, streams and the engine have been told to stop.
5. **Manual mode.** A copy that cannot be replaced says why and offers the release page: macOS running it
   from a translocated or disk-image copy, a folder this user cannot write, a Linux package that is not an
   AppImage.
6. **The next launch says how it ended.** A small record is written before the installer starts and compared
   with the running version, so a failed install comes back as "still on the old version", not as silence.
7. **IPC: six requests and one push**, matching `AppUpdateBridge`. No request carries an argument, so the
   window cannot name a version, file or address. Requests are taken only from the window's main frame, and
   the release page opened is the one main derived from its own feed.

## Release notes

The offer shows what is new in it, read from `.github/release-notes/v<version>.md` at the release's tag
(`raw.githubusercontent.com`, repository taken from the packaged feed URL). Not the GitHub API, which limits
anonymous requests per address, and not the release body, which also carries the install steps.

- The offer never waits. The notes arrive in the same state as `releaseNotes`, within 4 s, 20 KB at most. A
  failure is logged at debug level, never shown, and tried again at the next check that finds the version.
- The title and the closing changelog link are dropped in the main process; the app has its own.
- The text is fetched, so the editor draws a fixed subset and nothing in it can act: HTML appears as text, images
  are dropped, and **links keep only their words**. "Full release notes" opens the page main derived itself.

## What is trusted

HTTPS to GitHub and the checksums in the same release. That is the trust a download by hand has, no more: someone
who can publish to this repository's releases can ship an update. The checksum catches a damaged or
wrong file, not a hostile release; `codesign --verify` on an ad-hoc signature proves the bundle is intact,
not who made it. One difference from a manual download: a file fetched by the app carries no quarantine
mark, so macOS does not ask again at first launch. A Developer ID signature would close this gap, and then
the check should also require our team.

## Hardening after review

A security review of the first version found five gaps, closed the same day.

1. **A staged app must be the one we downloaded.** Seal, bundle id and version can all be forged with an
   ad-hoc signature, so another user of the Mac could plant an app beside one kept in a shared folder.
   `.FramePilot-update/` and its `unpacked` child are created with mode 0700 and used only while they are
   real directories, owned by this user and writable by nobody else. If another user owns the folder, the app
   switches to manual mode. A finished download leaves a receipt in `userData` (version, zip SHA-256, CDHash
   of the bundle); a staged app without a matching receipt is deleted.
2. **Rollback deletes nothing.** If something took the installed path during the swap, it stays, the
   backup keeps its name, and whatever is at the installed path is opened.
3. **A backup is deleted only by its recorded path.** The install record names it, and only the launch
   that finds the new version running deletes it. A name already in use is never reused: the next is
   "FramePilot (previous) 2.app".
4. **One packaged instance.** A second launch quits before it starts anything and the first comes to the
   front. The lock is released just before an installer starts, because the AppImage installer opens
   the new copy while the old one is still exiting. Development builds take no lock.
5. **The page is checked, not only the frame.** Update requests are refused unless the main frame shows the
   app's own page, and the window cannot navigate away from it.

**Open risk:** on Windows the downloaded installer waits in electron-updater's cache and is not hashed
again right before it runs. A program already running as the same user could replace it in between.

## Not done

- No automatic download or install, no downgrade, no channel switch in the app.
- No partial (delta) downloads. The feed address always serves the newest release, so the block map of the
  version being replaced is not there to compare with. A retry starts over.
- macOS downloads do not use a system proxy: redirects are followed by hand to refuse a non-HTTPS hop, and
  Electron's own `net.fetch` cannot do that.

## Consequences

- The Windows installer is now named `FramePilot-Setup-<version>.exe`. The feed for 0.1.1 names
  "FramePilot Setup 0.1.1.exe" while GitHub renamed the uploaded file to dots, so the address in the feed
  answered 404. It never mattered while the app only read the version.
- Release asset names and `SHA256SUMS-macOS-*.txt` are now an interface: installed apps depend on them.
- 0.1.1 and older never offer an update: they read `autoUpdater` as a named export of electron-updater, which Node
  does not provide, so every check failed (found on the 0.2.0 draft). `loadAutoUpdater` reads the default export. The first in-app update is from the first release with this.
- `FRAMEPILOT_UPDATE_SIMULATE` shows the UI in development; a packaged app ignores it.
- **Reversal:** with a Developer ID certificate, macOS can move to electron-updater's own path, and
  `mac-backend.ts` and `mac-swap.ts` go away.
