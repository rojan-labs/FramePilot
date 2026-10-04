# Home screen

FramePilot's home screen has one job: get the editor back into an edit. Almost every launch reopens the last project, so that project leads the screen and plain Enter opens it. Starting something new is the other job, one button away. Everything else is a bin of projects. It uses the editor's own design tokens, so the light and dark themes carry over unchanged.

## Layout

1. **Header:** the FramePilot mark and one appearance toggle. It lines up with the content column below.
2. **Toolbar:** the **Projects** heading with the project count, then search, **Open…** and **New project**.
3. **The bin:** a grid of project tiles. The most recently opened project is the first tile and is double size once the window has room for two columns; on a phone it takes the full row.

Each tile shows the project's poster inside a black program monitor at the project's own frame shape. A 9:16 short is pillarboxed, a 2.39:1 project letterboxed, and a 16:9 cut fills the monitor. Projects can be told apart by shape before their names are read. The monitor stays dark in the light theme, as a program monitor does. Under the monitor are the name, the frame as editors say it ("9:16 · 30 fps"; the first tile adds the size, "1080 × 1920") and the date. The first tile says "Opened today at 8:36 PM" and shows **Continue ↩**. A project without a poster shows its frame size inside the frame. One whose frame is unknown (browser projects, or a file whose head does not carry it) shows a neutral monitor.

The page scrolls under a fixed header. Names truncate with an ellipsis; the full path is the tile's tooltip.

## Keyboard

| Key | Does |
| --- | --- |
| Enter (nothing focused) | Open the last project |
| ⌘N / Ctrl+N | New project |
| ⌘O / Ctrl+O | Open a project file (desktop) |
| / or ⌘F | Focus search |
| ↓ in search, then arrow keys | Move between tiles, by the laid-out grid |
| Enter on a tile | Open it |
| Esc in search | Clear it, then leave it |

None of these fire while a dialog (New project, Settings) is open, and Enter only resumes when no control has focus, so it never fires behind a focused button.

## States

- **Loading:** skeleton tiles in the final layout until the first page arrives. The old list flashed "No projects yet" first.
- **First run:** a monitor holding an empty vertical frame, one line on what to do, and **New project**, **Open…** and **Show projects folder**. The toolbar actions are hidden so the page offers one of each.
- **Searching:** matches every word of the query in any order, ignoring case and accents. It loads the remaining pages so the whole folder is searched, not just what was shown. With no match: "No projects match “…”" and **Clear search**.
- **Open failed:** a persistent alert above the bin that says why, dismissed explicitly (it is the answer to a click, so it must not vanish on its own).
- **More:** the first 12 projects load with the screen; **Show N more** appends the next 12. Twelve divides into two, three, four and six columns, so a full page never leaves a ragged row.

On desktop each tile also has **Show in Finder** (Windows/Linux: **Show in folder**) on the monitor's corner. It appears on hover or focus, always on touch screens, and goes through the existing sandboxed reveal.

## Theme behavior

The appearance control resolves the effective theme, including the `system` preference, and switches directly between light and dark. It uses the same persisted setting as the editor's top bar.

## Project list behavior

On desktop the bin holds every project in the FramePilot Projects folder (`FRAMEPILOT_PROJECTS_ROOT`, by default `~/Documents/FramePilot Projects`), not only the recently opened ones.

- **Order:** recently opened projects first, in recents order, then every other project by when its file last changed, newest first. The date is when it was last opened (recents) or last changed (the rest); hovering it says which.
- **What counts as a project:** `*.fp.json` files at the top level of the folder. Pre-migration backups (`<project>.v<N>.backup.fp.json`), hidden files, subfolders (`media/`, `exports/`, `.framepilot-derived/`) and symlinks leading outside the folder are left out. So is a recent project whose file is gone or lies outside the folder, since opening from here is sandboxed to the folder.
- **What main reads:** only the first 64 KiB of each file, and only for the entries on the page being returned. From that head it takes the top-level `name` (recents keep the name stored with the recents entry), the top-level `fps` and `resolution` (the writer puts both in the first couple of hundred bytes), and the first asset thumbnail path. A project file runs to several MB, so the list never parses a whole one.
- **Posters:** asset thumbnails are full-resolution frames, often several MB of PNG, far too heavy for a grid. Main makes a small JPEG (at most 480 px on the long side, typically 25–85 KB) with the OS thumbnailer: Quick Look on macOS and the Windows Shell, both asynchronous and decoding at the size asked. On Linux it decodes the frame instead. The JPEG is cached at `.framepilot-derived/home-posters/<key>.jpg` inside the projects folder, where the `fp-media://` protocol already serves media. The key covers the source's path, size and modification time, so a re-derived thumbnail gets a fresh poster. A listing waits at most 1.5 s for a poster still being made; past that the entry is listed without one, and the poster appears from the next listing on. This cache is the listing's only write.
- **Opening** a tile goes through the same sandboxed open as a recent project.

The renderer asks main for one page at a time over the `framepilot:project:list` channel (`listProjects({ offset, limit })` on the bridge). Main validates the request, since the renderer is untrusted: `offset` must be a whole number of 0 or more and `limit` one of 1 or more, capped at 50. A missing or unreadable folder lists nothing rather than failing, and main never creates the folder to list it. The listing lives in `apps/desktop/electron/projects/project-list.ts` (logic and head probing), `project-list-io.ts` (sandboxed file access and the poster cache) and `home-poster.ts` (the Electron thumbnailer). The renderer side is `HomeScreen.tsx`, `useHomeProjects.ts` and the pure formatting in `homeProjectFormat.ts`.

A desktop app whose preload does not have `listProjects` yet (a development build not restarted since the change), or whose listing fails, falls back to the recently opened list under the heading **Recent projects**, bounded to 100 entries, so the screen is never blank.

In browser mode, **Open…** stays disabled with a tooltip saying why: choosing a project file is a desktop capability. Browser projects have no posters or frames, so their tiles show the neutral monitor.
