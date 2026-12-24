# ADR 0201 — Footage is linked in place, not copied; a moved file is offline, not lost

- **Status:** Accepted
- **Date:** 2026-10-06
- **Amends:** ADR 0025 (path sandbox: one read-only exception), ADR 0013 (desktop import copies
  bytes into the project).
- **Relates to:** ADR 0094 (background proxy derivation, delivered here for bin imports),
  BR4.14 (replace an asset's file).
- **Decided by:** the maintainer, 2026-10-06: "importing lots of big files takes a very very long
  time … make it like Premiere, handling all the references … what if the video moves from the
  original destination?"

## Context

Every bin import copied the whole file into `media/<project>/` before its card appeared. The
renderer read it in 16 MB slices and sent each one over IPC, the main process appended it to a
`.part` file, and only then did the engine probe it and build its proxy. A drop of twenty
camera files waited on twenty multi-gigabyte copies, done one after another, and the projects
folder held a second copy of all the footage.

Premiere Pro, DaVinci Resolve and Final Cut Pro all reference media where it already is.
Importing moves no bytes. A file that moves later shows as **Media Offline** until it is
relinked, and the edit is never lost. Final Cut's "Leave files in place" is literally a symlink
inside the library. All three still copy where a reference would be wrong: Premiere's ingest
copy from camera cards, and Final Cut's "Copy to library".

The editor-facing promise is the same: a bin full of camera files in seconds, and an edit that
survives the footage moving.

## Decision

**1. Import links.** The main process symlinks the original into `media/<projectId>/<name>`
(`apps/desktop/electron/projects/media-link.ts`). `asset.path` keeps its project-relative shape
(`media/p1/A001.mov`), so nothing that reads it changes: the engine, the `fp-media://` preview,
capability packs, transcription and the AI asset check. Importing a file the project already
links returns the existing link, which also reuses its proxy and thumbnails.

**2. Copy where a link would be wrong.**
- Files on removable media are copied: `diskutil` reports `RemovableMedia`, a Secure Digital
  bus or a disk image. A camera card is ejected and reused. An external SSD reports
  `RemovableMedia: false` and is linked.
- A system that refuses a link is copied to. That is Windows without developer mode.
- Copies run in the main process with a copy-on-write clone where the volume supports it. They
  never go through 16 MB renderer chunks. AI sidebar attachments stay copies, because their
  folder is swept.

**3. One read-only exception to the sandbox.** `resolveMediaWithin` (TS) and
`resolve_media_within` (engine) accept exactly one extra shape:
- a symlink whose own directory is inside the projects root,
- and whose target is a regular file with a media extension (`LINKABLE_MEDIA_EXTENSIONS`; the TS
  and Python lists are held equal by a test).

Every route that only reads a clip uses them. Everything that writes keeps the strict resolver,
which still rejects the link, so no render, matte or proxy can ever be written through a link
onto the user's original.

**4. A moved original is offline.** A dangling link resolves inside the sandbox and reads as
missing. It is not treated as an escape. The host's `mediaStatus` reports each path as online
or offline, plus where its link last pointed. The bin asks again when its files change and
whenever the window regains focus. An offline card dims and shows an **Offline** badge, the bin
shows one banner with **Relink…**, and export names the offline clips and does not start. The
preview keeps playing an offline clip's proxy when one exists, as Premiere does.

**5. Relink repoints the link in place.** Main shows its own file dialog, opened at the
original's last folder. It then proves the chosen file is the same clip:
- same kind;
- duration within max(0.5 s, 2 %);
- probed by the engine through a trial link, so a refused file never touches the clip.

Only after that does it rename the trial link over the old one. Because `asset.path` does not
change, no edit is made and the derived media keyed by that path is reused.

Then every other offline clip whose file is in the chosen folder, under the same sub-path or the
same name, is reconnected too, with the same check. This is Premiere's "relink others
automatically". A file that comes back gets a revision in its `fp-media://` URL query, so the
monitor fetches it again without a restart.

## Consequences

- **Import costs no copy, and the card no longer waits for the engine.** The bin adds the asset
  as soon as the file is placed. Waveform, thumbnails, proxy and the brain's fingerprint are
  derived behind it, two at a time, and land through a store action outside the undo history
  (`setDerivedAssetMedia`): a proxy arriving is not an edit. Live, a 1 GB file's card took
  0.07 s, down from 43 s.
- **Proxies decode with VideoToolbox on macOS.** That is 2x faster on 4K 10-bit HEVC, and the
  output is bit-identical (PSNR inf) because the encoder is unchanged. With nothing waiting on
  the transcode, long sources get a proxy too:
  - the cap went from 15 minutes to 4 hours;
  - the timeout became a floor scaled to the source.
  This closes PB10.1.
  *Amended 2026-12-24:* only where the hardware is worth it. See ADR 0052, "Amendment: the decoder".
- **The agent knows which footage is offline.** The desktop reads it before each run, and the
  context carries a "Media offline" block. The engine's own refusal names the file and the
  remedy.
- **Moving the projects folder to another machine leaves every linked clip offline** until it is
  relinked. Relinking one clip brings back the clips that sit beside it. Premiere behaves the
  same way. A "collect files into project" command is the follow-up that makes a project fully
  portable.
- **A shared project folder can carry a planted link.** The extension rule bounds what it can
  reach to media files. Hosted transcription and indexing upload a clip's bytes, so an
  unrestricted link would have been an exfiltration path.
- **Asset-path invariants:**
  - The import name check uses `lstat`, so a new import can never take an offline clip's name
    and overwrite its link.
  - Caches keyed on a media file's size and mtime use `stat`, so a re-exported original behind
    a link invalidates them.
  - The pre-existing "replace this clip's file" relink also links the chosen file into the media
    folder. It used to store a path outside the projects folder, which preview and export refuse.
- **Known edge:** redoing an undone import restores the card without its derived media, so the
  preview plays the original. Rewriting committed patches to carry it would change what a patch
  id stands for.
- **Deferred:**
  - macOS bookmarks, which would follow a file moved on the same disk with no relink.
  - "Collect files into project".
  - A live check on Windows, where links fall back to copies.
