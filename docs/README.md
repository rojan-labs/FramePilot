# FramePilot Documentation

FramePilot's documentation is organized by purpose. Use this page to find the right source
instead of treating every Markdown file as an equally current capability statement.

Documentation drift is a bug. A change that alters behavior, contracts, setup, architecture,
security, release mechanics, or user-visible capability must update the relevant living
source in the same pull request.

## Source of truth map

| Question | Canonical source |
| --- | --- |
| What is FramePilot? | [`../README.md`](../README.md) |
| What is implemented now? | [`reports/STATUS.md`](reports/STATUS.md) and the current code |
| What changed for users? | [`../CHANGELOG.md`](../CHANGELOG.md) |
| What work is complete or pending? | [`../plan/PLAN.md`](../plan/PLAN.md) |
| What is the long-term product intent? | [`PRD.md`](PRD.md) |
| Why was a technical decision made? | [`adr/`](adr) |
| What contracts must code follow? | [`api/`](api) and the source schemas |
| How do I develop or operate the project? | [`guides/`](guides), [`runbooks/`](runbooks), and [`../CONTRIBUTING.md`](../CONTRIBUTING.md) |
| What must I set up by hand before shipping? | [`runbooks/shipping-setup.md`](runbooks/shipping-setup.md) |
| What does the editor UI look like, and why? | [`DESIGN_SYSTEM.md`](DESIGN_SYSTEM.md) |
| What was asked of an agent on a past mission? | [`prompts/`](prompts) |
| What did a finished work session find? | [`history/`](history) |

The PRD is product intent, not a shipped-feature checklist. The plan is a detailed living
execution record, not an onboarding guide. ADRs preserve decisions at the time they were
made and may be superseded by later ADRs. The status report is the concise current-state
snapshot.

## Start here

### New contributor

1. [`guides/onboarding.md`](guides/onboarding.md)
2. [`../CONTRIBUTING.md`](../CONTRIBUTING.md)
3. [`architecture/overview.md`](architecture/overview.md)
4. [`../AGENTS.md`](../AGENTS.md) and the canonical [`.agents/`](../.agents) tree
5. The relevant contract, guide, ADR, and current plan section for the change

### Product or architecture review

1. [`reports/STATUS.md`](reports/STATUS.md)
2. [`../README.md`](../README.md)
3. [`architecture/overview.md`](architecture/overview.md)
4. [`../CHANGELOG.md`](../CHANGELOG.md)
5. [`../plan/PLAN.md`](../plan/PLAN.md)

### Setup or troubleshooting

1. [`guides/getting-started.md`](guides/getting-started.md)
2. [`guides/configuration.md`](guides/configuration.md)
3. [`guides/ai-providers.md`](guides/ai-providers.md)
4. [`runbooks/render-debugging.md`](runbooks/render-debugging.md)
5. [`runbooks/ci-cd.md`](runbooks/ci-cd.md)

## Architecture

| Document | Scope |
| --- | --- |
| [`architecture/overview.md`](architecture/overview.md) | Current process model, authority boundaries, preview and render split, AI run flow, storage, MCP, and packaging. |
| [`architecture/timeline-and-patch-engine.md`](architecture/timeline-and-patch-engine.md) | Project model, operations, patches, validation, inversion, diff, undo, and migrations. |
| [`architecture/ai-engine.md`](architecture/ai-engine.md) | Providers, context, tools, skills, orchestration, memory, review, and completion. |
| [`architecture/render-engine.md`](architecture/render-engine.md) | Python sidecar, media analysis, compilation, rendering, validation, and preview parity. |
| [`architecture/desktop-shell.md`](architecture/desktop-shell.md) | Electron main process, IPC, project authority, sidecar lifecycle, storage, recovery, and packaging. |
| [`architecture/editor-ui.md`](architecture/editor-ui.md) | React editor structure, timeline, program monitor, inspector, effects, captions, and interaction boundaries. |

## API and contracts

| Document | Scope |
| --- | --- |
| [`api/timeline-schema.md`](api/timeline-schema.md) | Project and timeline schema, versions, and migrations. |
| [`api/patch-format.md`](api/patch-format.md) | Patch envelope, operations, validation, and reversibility. |
| [`api/ai-tools.md`](api/ai-tools.md) | Tool registry, tool categories, mutation contract, and authoring rules. |
| [`api/editor-capabilities.md`](api/editor-capabilities.md) | Discoverable editor commands/properties and their executable contract links. |
| [`api/capability-packs.md`](api/capability-packs.md) | On-demand pack identity, project pins, installation, storage, and worker boundaries. |
| [`api/temporal-evidence.md`](api/temporal-evidence.md) | Typed frame/range/scope/motion/audio evidence and deterministic review. |
| [`api/python-engine-api.md`](api/python-engine-api.md) | FastAPI sidecar endpoints and CLI commands. |
| [`api/mcp-server.md`](api/mcp-server.md) | External MCP surface and session behavior. |

When prose and an executable schema disagree, the executable schema is authoritative and
the prose must be corrected.

## Guides

### Setup and configuration

- [`guides/onboarding.md`](guides/onboarding.md)
- [`guides/getting-started.md`](guides/getting-started.md)
- [`guides/LOCAL_SETUP.md`](guides/LOCAL_SETUP.md)
- [`guides/configuration.md`](guides/configuration.md)
- [`guides/settings.md`](guides/settings.md)
- [`guides/ai-providers.md`](guides/ai-providers.md)
- [`guides/agent-harnesses.md`](guides/agent-harnesses.md)

### Editing and AI workflows

- [`guides/ai-sidebar.md`](guides/ai-sidebar.md)
- [`guides/context-and-memory.md`](guides/context-and-memory.md)
- [`guides/transcription.md`](guides/transcription.md)
- [`guides/captions.md`](guides/captions.md)
- [`guides/text-overlays.md`](guides/text-overlays.md)
- [`guides/transitions.md`](guides/transitions.md)
- [`guides/elements.md`](guides/elements.md)
- [`guides/stock-sourcing.md`](guides/stock-sourcing.md)
- [`guides/project-brain.md`](guides/project-brain.md)
- [`guides/media-intelligence.md`](guides/media-intelligence.md)

### Engineering workflows

- [`guides/adding-a-timeline-operation.md`](guides/adding-a-timeline-operation.md)
- [`guides/writing-tests.md`](guides/writing-tests.md)
- [`quality/MANUAL_TESTING.md`](quality/MANUAL_TESTING.md) — the manual capability checklist
- [`quality/BASELINES.md`](quality/BASELINES.md) — the golden-eval baseline log
- [`guides/mcp-server.md`](guides/mcp-server.md)
- [`guides/performance-budgets.md`](guides/performance-budgets.md)
- [`guides/ui-system.md`](guides/ui-system.md)
- [`guides/release-checklist-v1.md`](guides/release-checklist-v1.md)

## Architecture decision records

The complete decision history lives in [`adr/`](adr). Read the newest relevant ADR and
follow its supersession notes. Important current boundaries include:

- pnpm and Turborepo monorepo organization.
- Electron as the desktop host.
- MoviePy and FFmpeg as the deterministic export engine.
- Typed timeline and patch engine before AI mutation.
- Canonical `.agents/` repository automation.
- Cross-language schema generation.
- Streamable HTTP MCP transport on loopback.
- Bundled Python engine and production packaging.
- Project Brain and visual search storage.
- Catalog-driven effects and transitions.
- Keyframe and Bezier schema behavior.
- Model vision through export-compiler frame inspection.
- Elements: shapes are drawn by the engine (0190), an element is an overlay (0191), loops are
  keyframes (0192), and Pexels media may be a manual picture-in-picture (0193).
- Text overlays take the caption typography, drawn by the caption rasterizer (0194).
- One bounding box moves, resizes, stretches and rotates every layer on the monitor (0195).
- The router reads a request's finished length and what it continues, quote-grounded; no
  pattern reads a request (0196).

ADRs are historical records. Do not silently rewrite an accepted decision to describe a new
architecture. Add or supersede an ADR when the decision changes.

## Runbooks

| Document | Scope |
| --- | --- |
| [`runbooks/render-debugging.md`](runbooks/render-debugging.md) | Failed renders, media inspection, validation, and diagnostics. |
| [`runbooks/security-hardening.md`](runbooks/security-hardening.md) | Sandbox, IPC, secrets, local services, and security review. |
| [`runbooks/ci-cd.md`](runbooks/ci-cd.md) | CI gates, reports, and failure investigation. |
| [`runbooks/release.md`](runbooks/release.md) | Packaging, signing, release artifacts, SemVer, and changelog workflow. |
| [`runbooks/shipping-setup.md`](runbooks/shipping-setup.md) | Every variable, secret, certificate, and dashboard step a human must supply before a release can ship. |
| [`runbooks/elements.md`](runbooks/elements.md) | Missing or soft stickers, element placement, and what the release checks guarantee. |

## Reports

| Document | Scope |
| --- | --- |
| [`reports/STATUS.md`](reports/STATUS.md) | Current implementation, lifecycle, boundaries, and latest recorded verification. |
| [`reports/README.md`](reports/README.md) | Human-written reports in `docs/reports` versus generated artifacts in `/reports`. |

## Prompts

Briefs handed to a coding agent as a whole task. They are instructions to an agent, not
statements about what the product does, so read them as intent and check the code for the
outcome. Source comments across the repository cite them by bare filename (`PROMPT.md §6`).

| Document | Scope |
| --- | --- |
| [`prompts/PROMPT.md`](prompts/PROMPT.md) | The full-system mission: orchestration, context, editing quality, UX, performance. |
| [`prompts/AI_PROMPT.md`](prompts/AI_PROMPT.md) | The autonomous run-to-completion brief for [`../plan/system-mission/`](../plan/system-mission), which is planned but not executed. |
| [`prompts/design.md`](prompts/design.md) | The editor-surface design brief, in skill form. [`DESIGN_SYSTEM.md`](DESIGN_SYSTEM.md) remains the authority for tokens. |
| [`prompts/ui-revamp/`](prompts/ui-revamp) | The UI revamp master prompt, teardown quality bar, sign-off, and the logo source files. |

## History

Records of finished work, kept as written. They are dated snapshots, not current-state
documents: where one disagrees with the code, the code is right.

| Document | Scope |
| --- | --- |
| [`history/TRACKING.md`](history/TRACKING.md) | The 1.0 readiness loop, including the per-call latency measurements that source comments cite as `TRACKING.md §W`. |
| [`history/UI_AUDIT.md`](history/UI_AUDIT.md) | The presentation-layer audit that preceded the revamp. |
| [`history/PROGRESS.md`](history/PROGRESS.md) | The revamp checklist, item by item. |
| [`history/TESTING_PLAN.md`](history/TESTING_PLAN.md) | The manual test plan scoped to the visual-understanding pull request. |

## Documentation maintenance

When changing the repository:

1. Update the closest behavior or contract guide.
2. Update the architecture overview when a process, authority, storage, or execution
   boundary changes.
3. Update `CHANGELOG.md` for user-visible behavior.
4. Update `plan/PLAN.md` for completion state or remaining work.
5. Update `reports/STATUS.md` only for a meaningful current-state change.
6. Add or supersede an ADR for a durable architectural decision.
7. Verify commands and version requirements against executable configuration such as
   `package.json`, `.nvmrc`, `pyproject.toml`, and `.env.example`.
8. Preserve historical records. Correct broken links or factual mistakes, but do not make an
   old ADR or changelog entry pretend it was written with later knowledge.

Use the `docs-maintainer` skill under `.agents/skills/` when an agent performs the update.
