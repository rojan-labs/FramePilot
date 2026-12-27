# Home screen

FramePilot's home screen is organised by what people come to it for, in that order. Almost every launch reopens the last project, so that comes first. Starting a new one comes next, by the shape it will be watched in or from the footage itself. Finding an older project is the bin below. The screen uses the editor's own design tokens, so the light and dark themes carry over unchanged.

## Layout

1. **Header:** the FramePilot mark on the left. On the right: **Open…** and the appearance toggle. Below 480 px wide, Open shows as an icon. The header lines up with the content column.
2. **Continue:** a resume card for the last project. It shows the poster, "Opened today at 9:04 PM", the name, the full frame ("9:16 · 1080 × 1920 · 30 fps"), **Continue editing ↩** (the page's one accent button) and **Show in Finder**. Poster and text sit side by side from 760 px, stacked below.
3. **Start something new:** the five canvas shapes (vertical, portrait, square, horizontal, wide), drawn to scale on one line, each opening the New project dialog with that shape chosen. Under them, **New project** (the last format used) and **Start from footage**. It stands beside the resume card from 1040 px and below it when narrower.
4. **Projects:** the heading with the project count and search, then every other project as a tile. While browsing, tiles are grouped into **This week**, **This month** and **Earlier** by when each was last worked on: people remember projects by when, and a tile already says "Today" or "Yesterday". The groups are coarse on purpose, because day-sized groups of two or three projects each left a mostly empty row. With only one group there is no heading. The resumed project is left out of the groups (its card is right above), but a search still finds it.

Each project is shown as its poster inside a program monitor at the project's own frame shape. A 9:16 short is pillarboxed, a 2.39:1 project letterboxed, and a 16:9 cut fills the monitor, so projects can be told apart by shape before their names are read. Where the frame does not fill the monitor, the bars are filled with a dimmed, blurred copy of the same poster, as video players do. A vertical project then reads as a picture rather than a black slab, and the sharp frame on top still shows its true shape. The monitor stays dark in the light theme, as a program monitor does.

A tile is one card: hovering lifts the whole thing (monitor, name and facts) onto a surface background, strengthens the monitor's edge and brightens the poster. **Show in Finder** (Windows/Linux: **Show in folder**) appears on the monitor's corner on hover or focus, and always on touch screens. A project without a poster shows its frame size inside the frame. One whose frame is unknown (browser projects, or a file whose head does not carry it) shows a neutral monitor.

The page scrolls under a fixed header. Names truncate with an ellipsis; **Show in Finder** leads to the file.

## Starting from footage

Files dropped anywhere on the home screen open the New project dialog with that footage in it. While files are over the window, the whole of it says so. A drop with nothing to import (a PDF, a folder, a project file) says why in the alert above the content.

## The New project dialog

Left: the project's own monitor. It takes the chosen shape and shows the first piece of footage the way the editor will place it, whole and with bars where the shapes differ. Right: the settings.

- **Project name** is filled in and selected, so typing replaces it and Enter creates the project. Footage names it when nobody has typed a name.
- **Shape** is the monitor's own list of canvas presets (`ORIENTATION_PRESETS`) plus **Custom**, which takes even sides from 240 to 7680 pixels. Arrow keys move the choice.
- **Size** is 720p, 1080p, 1440p or 4K by the short side; **Frame rate** is 24, 25, 30, 50 or 60.
- **Footage** is optional: drop or choose files, and leave any of them out again.

**Footage decides the shape until the person does.** Bringing in a horizontal clip switches an untouched format to horizontal. The size stays as chosen, because 4K footage is usually cut in a 1080p project. A frame that matches no preset becomes a custom size with the footage's own pixels. After a deliberate choice the dialog only says there will be bars and offers **Match footage**.

The format is remembered on this machine (`framepilot.newProjectFormat` in local storage) and used for the next project. The project is saved first, then its footage is imported by the media bin through the same path as any other import, so linking in place, waveforms, proxies and automatic transcription all behave as usual.

The pieces: `HomeStart.tsx` (shapes and actions), `NewProjectDialog.tsx`, `useFileDrop.ts`, and the pure rules in `editor/projectFormat.ts` and `editor/footageDrop.ts`.

## Keyboard

| Key | Does |
| --- | --- |
| Enter (nothing focused) | Open the last project |
| ⌘N / Ctrl+N | New project |
| ⌘O / Ctrl+O | Open a project file (desktop) |
| / or ⌘F | Focus search |
| ↓ in search, then arrow keys | Move between tiles by the laid-out grid, across groups |
| Enter on a tile | Open it |
| Esc in search | Clear it, then leave it |

None of these fire while a dialog (New project, Settings) is open, and Enter only resumes when no control has focus, so it never fires behind a focused button.

## States

- **Loading:** the start panel works at once; beside it, a skeleton of the resume card and a row of tiles, in the final layout, until the first page arrives.
- **First run:** the start panel is the page, with the shapes drawn large, one line on what to do, and **New project**, **Start from footage**, **Open…** and **Show projects folder**. The header's Open is hidden so the page offers one of each.
- **Searching:** matches every word of the query in any order, ignoring case and accents, and shows the results as one ungrouped grid. It loads the remaining pages so the whole folder is searched, not just what was shown. With no match: "No projects match “…”" and **Clear search**.
- **Open failed:** a persistent alert above the bin that says why, dismissed explicitly (it is the answer to a click, so it must not vanish on its own).
- **More:** the first 12 projects load with the screen; **Show N more** appends the next 12. Twelve divides into two, three, four and six columns, so a full page never leaves a ragged row.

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
