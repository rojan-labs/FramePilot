# Settings control room

FramePilot settings are device preferences and service configuration. They do
not edit the current project or bypass the typed timeline-patch path. Changes
save automatically on the current device; **Reset to defaults** restores editor
preferences without deleting projects, media, AI keys, or learned workflows.

Open Settings from the application bar or press `⌘,`. The dialog restores focus
to the control that opened it, traps keyboard focus while open, closes with
Escape, and supports Arrow keys plus Home/End between its section tabs.

## Compact desktop layout

The desktop Settings surface is a compact editor utility with the restrained,
low-elevation pattern used by tools such as Notion, Linear, and Cursor. The
visual hierarchy is intentionally quiet: a small title lockup, grouped navigation
on the left, a readiness summary at the bottom of the rail, and flat bordered
setting groups in the main pane.

The active navigation item uses a neutral surface instead of an accent-colored
selection. Settings groups use subtle one-pixel structure, modest corner radii,
compact rows, neutral segmented controls, and low-profile switches. Accent color
stays reserved for focus, status, and product actions. The visual language uses
FramePilot's shared light/dark design tokens rather than a Settings-specific
palette.

Settings-specific layout remains in `apps/web-editor/src/settings-dialog.css`.
Cross-surface readability, hit-target, density, and focus rules live in
`apps/web-editor/src/editor-foundation.css`, while shared values live in
`packages/ui/src/tokens.css`. Settings consumes the shared `Switch` and
`SegmentedControl` primitives from `@framepilot/ui`, so their keyboard semantics
and state behavior cannot drift from future preference surfaces.

Dense UI text keeps the shared 11px ordinary-interface floor. Compact density
reduces spacing and control chrome while preserving readable typography instead
of lowering the application's root font size. Switches retain at least a 24px
interaction target even though the visible thumb remains small.

The compact shell keeps the timeline and surrounding editor context recognizable
behind the modal while still leaving enough room for AI provider fields and
editing defaults. The user's **Interface density** preference continues to
control the main editor as before.

On wider displays, the short **Editing** and **Playback** groups can sit side by
side. Long sections such as **AI**, **Memory**, and **Shortcuts** remain vertically
scrollable within the content pane. At tablet-sized widths the rail becomes a
horizontal tab strip; the readiness summary is hidden to preserve room for the
actual controls. No preference or service option is removed by the responsive
layout.

## Sections

- **Display** controls System/Light/Dark theme, timecode versus seconds, and
  comfortable versus compact workspace density.
- **Editing** controls timeline snapping, clip thumbnails, playhead following,
  and the default duration for new elements (text overlays, shapes and stickers).
- **Playback** controls loop, composition-grid and safe-area defaults, plus reduced
  motion. The program monitor uses the product preview path automatically, so
  preview-engine selection is not exposed as a preference.
- **AI** connects providers: API keys, sign-in and server addresses. The model and its effort
  are chosen inside the message box ([`ai-sidebar.md`](ai-sidebar.md)). It also configures local or TwelveLabs speech-to-text, TwelveLabs media
  understanding, project preparation status, the Pexels key behind Elements → Photos
  and Videos, and the optional AI usage-details diagnostic.
  - **Photos & videos (Pexels)** is the one key field that never shows its value back. It is
    used only by the app's main process, so once saved it reads **Configured**
    with Replace/Clear rather than round-tripping to the editor window. Beneath
    it, the monthly provider quota is shown as last observed — see
    `stock-sourcing.md` for why the hourly limit is not shown alongside it.
- **Memory** stores cross-project audience, brand, caption, pacing, and platform
  preferences, plus saved workflow recipes. Project memory can override these
  defaults for an individual edit.
- **Privacy** owns the local diagnostics log: a crash and app-event record written to
  `telemetry.log` in the app data dir. It is **off** by default, FramePilot never uploads it —
  there is no network path out of that log at all — and the section names the file so it can be
  read or deleted. Turning it on takes effect immediately rather than at the next launch; turning
  it off stops the recording and leaves the existing file alone. `FRAMEPILOT_TELEMETRY=1` is only
  the default for a machine whose user has never touched the switch; once set here, the stored
  choice wins over the variable. The browser build keeps no log and says so instead of showing a
  switch that would do nothing.
- **Shortcuts** is the searchable view of the same canonical shortcut registry
  used by the editor, so the help surface cannot drift from actual commands.
- **About** (desktop only) shows the version you have, with a copy button, and where updates
  stand. One button always holds the next step: **Check for updates**, **Download**, then
  **Restart to update**. A newer version found in the background also shows as an **Update**
  button in the application bar. Restarting asks first, saves the open project, and names an
  export or AI edit that would be stopped. A copy that cannot replace itself (run from outside the
  Applications folder, or installed from a `.deb`) says why and opens the download page instead.

## Readiness rail

The desktop layout keeps three compact signals visible while navigating:

- **Preferences** confirms that settings are local to the device.
- **AI provider** reports the active provider or directs the user to set one up.
- **Footage** reports whether a project is open.

These are informational only. They do not add a second source of truth for AI or
project state.

## Privacy and safety

Provider keys are stored through the existing AI configuration boundary and are
never displayed back by the desktop main process. They are also **encrypted at rest** (ADR 0205):
`ai-config.json` holds ciphertext bound to your OS user through the system keychain — Keychain on
macOS, DPAPI on Windows, the Secret Service on Linux — the same protection as the license record.
Where a machine offers no keyring the file stays readable rather than the app refusing to save
anything, and a key that cannot be decrypted reads as "no key saved" instead of being sent to a
provider as gibberish. Local transcription stays on
this device. Configuring TwelveLabs allows selected media to be sent to its hosted
service for transcription or semantic media understanding and may use provider
credits. See the [Media Intelligence guide](./media-intelligence.md) for the
service-specific behavior.
