# Linked media: import in place, offline, relink

The desktop app does not copy your footage into the project. Like Premiere Pro and DaVinci
Resolve, it references each file where it already is, so importing a 40 GB camera file takes as
long as importing a photo. Decision record: [ADR 0201](../adr/0201-media-linked-in-place.md).

## What import does

| Where the file is | What the bin does |
| --- | --- |
| Internal disk, an external SSD, a network drive | **Links** it: a symlink in `media/<project>/` points at the original. |
| An SD card, card reader or mounted disk image | **Copies** it, because the card is ejected and reused. |
| Already inside the projects folder | Uses it where it is. |
| Windows without developer mode (links not allowed) | Copies it. |

Importing a file the project already links reuses that link, along with its proxy and
thumbnails. AI sidebar attachments are always copied.

The card appears as soon as the file is linked. Its waveform, thumbnails and preview proxy are
prepared in the background, two files at a time; the bin shows **Preparing previews for N
files… 42% You can edit meanwhile.** The waveform and thumbnails appear first, then the proxy.
Removing a clip while its proxy is being made stops the work. Sources up to 4 hours get a proxy.

On a Mac the engine picks the decoder that is faster for the file: the processor for H.264 up to
1080p, the hardware video decoder for 4K and HEVC. The proxy is the same either way.

The bin, the timeline and the assistant call a file by the name it had when you imported it, even
when the project stores it under another one (a second import of `ro.mp4` is stored as
`ro_2.mp4`). Hover the name in the bin to see the stored name.

The original stays yours. FramePilot only ever **reads** through a link: renders, mattes, proxies
and thumbnails are written to their own folders, and the sandbox refuses any write through a link.

## When a file moves

A clip whose original moved, was renamed, or sits on a drive that is not connected is
**offline**. Nothing in the edit is lost.

- The card dims and shows an **Offline** badge. Hover it to see where the file was last seen.
- The bin shows how many clips are offline, with a **Relink…** button.
- The monitor keeps playing an offline clip's proxy when it has one.
- **Export** names the offline clips and will not start until they are relinked, since the export
  always reads the originals.

The bin re-checks whenever you switch back to FramePilot. Plugging a drive back in brings its
clips back online by itself.

## Relinking

Click **Relink…** on the banner, or use **Relink media…** on an offline card (also under
**More actions**, Shift+F10).

1. The file dialog opens in the folder the file was last seen in. Choose the file.
2. FramePilot checks it is the same clip:
   - It must be the same kind of file (a picture for a picture, a video or sound file for
     anything else).
   - It must have the same length, within half a second or 2%, whichever is larger.
   - If either check fails, the clip stays offline and the bin says why, for example
     `"A002.mov" is 12.0 s long, but the clip is 45.0 s. Choose the original file.`
3. The clip reconnects. Its proxy, thumbnails and analysis are reused; nothing is re-imported.
4. **Every other offline clip found in that folder comes back too**, whether it is under the
   same sub-folder layout or has the same name. Moving a whole shoot folder therefore takes one
   relink.

Relinking an offline clip is not an edit and does not appear in the history. Relinking a clip
that is online replaces its file with another one, as an undoable edit.

## The assistant

Before each run the assistant is told which files are offline. It can still cut, move and trim
their clips, but it cannot export, transcribe, analyse or look at them, and it will name the
file and ask you to relink it rather than try.

## Moving a project to another computer

Linked clips point at files on this computer, so a projects folder opened elsewhere shows them
offline. Relink one clip per folder of footage on the new machine and the rest follow.

## For developers

- `apps/desktop/electron/projects/media-link.ts`: link, status, relink.
- `apps/desktop/electron/projects/volume-kind.ts`: removable-media detection.
- `resolveMediaWithin` / `resolve_media_within`: the read-only resolver. Use it only on paths
  you read. Use `resolveWithin` / `resolve_within` for anything you write.
- `apps/web-editor/src/editor/offlineMedia.ts`: the bin's offline state, relink, and export
  check.
- `mediaSrc` adds a `?r=<n>` revision to a path that came back from offline, so preview caches
  keyed by URL fetch it again.
