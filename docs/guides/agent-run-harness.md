# Headless agent-run harness

`apps/desktop/scripts/agent-run.ts` sends one Agent-mode prompt through the same
main-process path the desktop app uses, then writes down what happened. Use it to iterate on
agent-loop fixes and to measure real runs with the real model and real tools, without
clicking through the app.

## Why it exists

Unit tests and the golden harness drive the orchestrator directly. The desktop app adds a
lot on top of that: durable run start, the `AiStreamHub` hooks, host auto-commit of each
proposed patch, the auto-accept memory write, the sidecar executor with the desktop's
stock/music/sticker/transcription hooks, the tracking and masking executors, the temporal
evidence acquirer, the footage map, the shot ledger, session memory and the carried-forward
ledger. A fix that looks right in a unit test can still behave differently in the app. This
harness runs the desktop's own modules (`apps/desktop/electron/**`) wherever they don't need
Electron, so a run here behaves like a run there.

## Run it

Build first, one package at a time. The harness imports the built `dist/`:

```sh
pnpm --filter @framepilot/shared-types build
pnpm --filter @framepilot/timeline-schema build
pnpm --filter @framepilot/editor-core build
pnpm --filter @framepilot/capability-packs build
pnpm --filter @framepilot/ai-sdk build
```

Then run it detached, so a concurrent vitest can't kill it:

```sh
TSX=$(ls -d node_modules/.pnpm/tsx@*/node_modules/tsx | tail -1)/dist/cli.mjs
nohup node "$TSX" apps/desktop/scripts/agent-run.ts \
  --project "$HOME/Documents/FramePilot Projects/<project>.fp.json" \
  --prompt-file brief.txt \
  --out /path/to/scratch/run-1 \
  --max-usd 26.5 --max-minutes 120 > run-1.out 2>&1 &
```

| Flag | Default | Meaning |
| --- | --- | --- |
| `--project` | required | Source project. It is only read. |
| `--prompt-file` | required | The exact text the editor would type. |
| `--out` | required | Output directory. It must not be inside the source projects root. |
| `--timeline` | `empty` | `empty` gives the baseline: a fresh project's timeline (`tracks: []`) and no history. Assets, folders, fps, resolution and `aiMemory` stay as they are. `keep` uses the project unchanged, which is what you want for a follow-up turn on a previous `final-project.fp.json`. |
| `--history` | none | Earlier turns for a follow-up: an `AiMessage[]` JSON file, or a saved `conversation.json` (projected the way the sidebar does it). |
| `--conversation-id` | new UUID | Reuse this when you chain turns. |
| `--max-usd` / `--max-minutes` | SDK defaults ($5 / 20 min) | Settings → AI → Run budget. |
| `--plan-first` | off | The composer's plan-first toggle. |
| `--provider` | `activeProvider` from `ai-config.json` | For example `mock` for a free plumbing check. |
| `--model` | the provider's model in Settings → AI | Model under test for this run, for example `claude-opus-5-6`. See [Model under test](#model-under-test). |
| `--reasoning-effort` | the provider's effort in the app | `low`, `medium`, `high`, `xhigh` or `max`. A model that lacks the level runs at the nearest one it has. Only `claude-agent-sdk` and `openai-codex` use it, so it is refused for any other provider. |
| `--ask-policy` | `first-option` | How `ask_user` gets answered: `first-option`, `text:<answer>`, or anything else to send a fixed "decide yourself" sentence. |
| `--port` | `8812` | The harness starts its own sidecar on this port. |
| `--max-rss-gb` / `--max-swap-growth-gb` | `10` / `1.5` | Watchdog limits. Crossing either kills the whole process tree. |
| `--min-free-percent` | `10` | Watchdog floor on system free memory (`memory_pressure -Q`). On a Mac that already carries a lot of swap, swap growth over-reports (idle pages move out under file-cache pressure): loosen `--max-swap-growth-gb` and rely on this floor and `--max-rss-gb`. |
| `--skip-memory-check` | off | Skips the refusal to start when less than 40% of memory is free. |
| `--asr-provider` | the provider in Settings → AI | `whisper-cli` forces the engine's local whisper. Any other value is refused. See [Speech-to-text](#speech-to-text). |
| `--packs-from` | none (empty store) | Run over a copy of an installed Capability Pack store, so masking, background removal, subject detection and the local visual packs work as in the app. See [Installed Capability Packs](#installed-capability-packs). |
| `--save-prompts` | off | Save the text of every model request and its reply to `<out>/prompts/`. See [Outputs](#outputs-in---out). |

## Model under test

`--model` and `--reasoning-effort` replace the values the harness reads for the run's provider.
The change is in memory: `ai-config.json` is never written.

```sh
--provider claude-agent-sdk --model claude-opus-5-6 --reasoning-effort high
```

- Every agent call uses the override, including the request classifier. A fixed effort also
  replaces the lower effort the classifier asks for, as it does in the app.
- A tier set through `FRAMEPILOT_TIER_<TIER>_PROVIDER` alone follows the override when it names the
  run's provider. A tier with its own `FRAMEPILOT_TIER_<TIER>_MODEL`, or on another provider, keeps
  its model. Leave those variables empty to run everything on the model under test.
  `harness.log` has a `tier provider selected` line for each tier in use.
- Media captioning in the sidecar keeps the provider and model from Settings → AI. It describes
  footage and is not the agent.
- `harness.log` starts with an `agent under test` line, and `summary.json` records the same
  `provider`, `model` and `reasoningEffort`. `reasoningEffort: null` means no fixed value, so each
  call chose its own. `model` is the id that was requested: the provider adapters do not report
  which model served the call.

## Speech-to-text

`transcribe` uses the provider chosen in Settings → AI, as in the app. If that is a hosted one,
its key is in the OS keychain, which only Electron can open, so the run is told to add a key
that you have already added. Pass `--asr-provider whisper-cli` to use the engine's local whisper
for this run instead, or set the provider's environment variable. The local route needs a working
whisper setup: a whisper.cpp binary (`FRAMEPILOT_WHISPER_CLI`), or the local-Whisper pack through `--packs-from`.

## A project from raw footage

The harness edits a copy of a project that already exists. To verify an edit on new footage,
build that project first with `apps/desktop/scripts/import-project.ts`. It takes each file
through the path a desktop import takes, so the run sees what an editor's project would hold:
- the file lands in `media/<projectId>/` (an APFS clone) under the app's naming rules;
- `/asset-media` makes the proxy, peaks, thumbnails and the brain row, waited on with the app's own
  short repeated requests, so footage of any length imports here if it does in the app;
- the visual-index enrolment runs with the tiers and credentials the app uses (TwelveLabs
  and hosted labels when Settings → AI has them, so this spends those credits as an
  import would).

The project starts with an empty timeline, as a new one does.

```sh
nohup node "$TSX" apps/desktop/scripts/import-project.ts --name "X-59 first flight" \
  --media raw_a.mp4 --media raw_b.mp4 --root /path/to/scratch/projects \
  --width 1920 --height 1080 --fps 30 > import.log 2>&1 &
```

It prints the project path (`<root>/<projectId>.fp.json`) when the visual index has
settled. Pass that path to `agent-run.ts --project`, with an `--out` outside `--root`. Each
run clones the media, proxies and brain, so the import is paid once per project, not per
run.

## Installed Capability Packs

By default the run sees an empty pack store, which is what a fresh install sees:
`find_mask_targets` answers `pack_missing`, and `remove_background` estimates for the slow
Best engine and asks the editor to start the job. To edit with the packs the app has, pass
the app's store:

```sh
--packs-from "$HOME/Library/Application Support/@framepilot/desktop/capability-packs"
```

If you moved pack storage in Settings, pass the root named in
`capability-pack-location.json` instead. The directory must hold `index.json`.

What happens:

- The store (`index.json` and `packs/`) is **APFS-cloned** into `<out>/state/capability-packs/`.
  The store's lock directory and temp index are left out. Symlinks are kept as they are, so a
  dev-registered pack's `bin/python` still points at the same interpreter.
- The app's live store is never used directly. The pack service writes `lastUsedAt` and lease
  counts into the `index.json` of the store it runs over, and the running dev app owns that
  file.
- The runtime cache (`capability-pack-cache/`) is not copied. It only holds derived caches
  that a pack rebuilds when they're missing, and the run makes its own under `<out>/state/`.
- With Smart Mask 1.1.0 or later installed, background removal defaults to the Fast engine
  (Apple Vision), so a short clip's estimate stays under the 10-minute confirmation limit and
  the matte runs inside the tool call.
- As in the app, the visual-embed and visual-describe handles go out with visual-index and
  visual-search requests, and each request holds a pack lease. The local-Whisper runtime
  environment, if that pack is installed, is passed to the sidecar.

`harness.log` records what the run saw: the installed packs, their health, the matte engine
and whether the visual handles resolved.

**Disk cost.** A clone on the same APFS volume shares its blocks with the source, so the
6 GB store takes almost no space and copies in seconds. If `--out` is on another volume,
the copy falls back to a full byte copy of the store.

## Outputs (in `--out`)

- `events.jsonl`: every `AiEvent` as published to the renderer, including the `commit` stamp
  on each diff and transport truncation. It's the same stream the app stores.
- `conversation.json` and `run.md`: the conversation built the way `AiSidebar` builds it,
  exported with the app's own `toMarkdown`. Same format as the app's export.
- `final-project.fp.json`: the working project after every committed patch.
- `summary.json`: final status and settlement, wall time, model calls and tokens, tool calls
  by name and status, each diff with its operation types and commit verdict, steps
  (committed patches), operations applied, notices, errors, asks, the last two assistant
  messages, and peak process-tree RSS.
- `prompts/`, with `--save-prompts` only: `NNN-<requestId>.md` for each model request in call
  order, written before it is sent. It holds the reasoning effort, the tools with their size, and
  every message as sent, with its cache marks. Pictures appear as `[image WxH label]` lines and tool
  schemas are left out. `index.json` lists the sizes per request. `requestId` is the one in the
  `context_usage` events; a call with no such event is `unlabelled`. The text is the user's own
  project and conversation, so treat the folder like the project.
  - `NNN-<requestId>.response.md` is the reply: the visible text, then each tool call in order with
    its arguments as compact JSON. A retried request keeps the reply of the attempt that succeeded;
    a call that failed or was stopped has no reply file.
  - `index.json` rows also carry the reply's sizes: `textChars`, `reasoningChars` (thinking the
    provider streamed as text), `toolCalls`, `toolArgChars` (arguments plus tool names, and the
    same `ByName`), the token counts the provider reported, and `seconds`.
  - `summary.json`, inside `prompts/`, says what the run's output tokens were. It is rewritten
    after each call, so a killed run still has it. `argTokensEstimate` and `textTokensEstimate`
    are character counts divided by 3.2 and 4, not a tokenizer's figures.
    `unexplainedOutputTokens` is the rest of the output: thinking and wire overhead. It reads too
    low when `responsesWithoutUsage` is not 0. Prompt cache refreshes are not counted.
- `harness.log`, `sidecar.log`, `projects/` (the scratch projects root), and `state/` (run
  WAL, revisions, stock quota, and the pack store: empty, or the `--packs-from` clone).

## What differs from the app, and why

The header of the script lists every substitution. In short:

1. **Fetch.** Node's `fetch` stands in for `electronFetch`.
2. **Where state is written.** Writes that would go to `userData` land in `<out>/state/`.
   `ai-config.json` is read in place, read-only. The stock-quota file is copied in.
   **Provider keys saved in the desktop app are not readable here:** they are encrypted with the
   OS keychain (ADR 0205) and this harness runs under plain Node, with no `safeStorage`. Each
   such key reads as absent — logged as "a stored credential is encrypted and this process cannot
   decrypt it" — and the provider falls back to its environment variable, e.g.
   `ANTHROPIC_API_KEY`, which is how CI configures it anyway. The file itself is untouched.
3. **Projects root.** It is `<out>/projects/`. The media folder, the project's brain dir and
   the proxy/thumbnail dirs its assets reference are **APFS-cloned**, not symlinked. The
   engine's `resolve_within` resolves symlinks with realpath, so a symlink that points out
   of the sandbox is refused as path traversal. Clones cost no disk space and are
   independent of the source files. Nothing is ever written under the source projects root.
   **Media linked in place** (ADR 0201) is the exception: each link in the media folder, or named
   by an asset, is recreated and points at the same original. The rule is the app's own
   (`resolveMediaWithin`): the target must have a media extension and, if it exists, be a regular
   file. A link to a folder is left out, because a path below it could be written through to the
   original; a link to any other file is left out, because the app would refuse to read it. A
   recreated link can't be written through, since every write path uses the strict resolver. A
   link whose original has moved stays dangling, and the run is told that clip is offline, as in
   the app. `harness.log` lists those ids under `offline media`.
   Background-removal mattes are cloned too: every `artifact.key` of a `matte` mask anywhere in
   the project (clips, effect layers, presets, history) brings its `mattes/<key>/` folder, its
   `matte-tiers/<key>/` monitor tier and its `mattes/.results/<key>.json` record (the engine
   refuses a matte with no record once `.results` exists), so a follow-up run does not hit
   `matte_missing` and pay for the cut-out again.
4. **Sidecar.** The harness starts its own `uv run framepilot serve`, spawned the way
   `sidecar/spawn.ts` does it in dev.
5. **Capability packs.** The real `CapabilityPackDesktopService` runs over a store in
   `<out>/state/`. By default it's **empty**: tracking, masking and `detect_subjects` return
   exactly what the app returns when no pack is installed, and no visual-pack handles are
   sent. With `--packs-from`, it's a clone of the installed store, and the run uses the packs
   the way the app does.
6. **Renderer.** The harness sends what the renderer sends: the project snapshot, the
   interaction context at playhead 0 with no selection, empty user memory, the agent
   options, and the active provider. It appends events the way the sidebar does. The usage
   chip and the "no edits" notice come from sidebar settings and are not reproduced.
7. **Host side effects.** The file watcher, recovery snapshot, active-project pointer,
   `projectChanged` push, telemetry and license gate are dropped. The active project is
   fixed to the scratch copy.
8. **`ask_user`.** Questions are answered through the same durable `answer` command the
   renderer sends, following `--ask-policy`. `summary.json` lists every ask.
9. **Session warm-up.** The warm-up the app runs when a project opens is awaited before the
   prompt is sent.
10. **Claude Code session variables.** `CLAUDECODE`, `CLAUDE_CODE_*`, `CLAUDE_PID` and
    `CLAUDE_EFFORT` are removed from the environment. This keeps them from leaking into
    the `claude-agent-sdk` provider's `claude` child when you launch the harness from a
    Claude Code session.

## Traps

- The harness runs whatever `packages/*/dist` holds. Rebuild after editing SDK source, and
  record `git rev-parse HEAD` plus any uncommitted files the build included.
- An exported `FRAMEPILOT_AI_PROVIDER=mock` does **not** change the provider. The harness
  uses `ai-config.json`'s `activeProvider`, the same as the app, unless you pass `--provider`.
- Debug logging from the repo `.env` makes `run.out` large. `harness.log` is the short
  progress log.
- On a 16 GB machine, run one heavy job at a time. Don't run e2e, Playwright or a website
  build next to it.
