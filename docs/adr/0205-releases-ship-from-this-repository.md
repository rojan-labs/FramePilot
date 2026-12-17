# ADR 0205 — Releases ship from this repository, and a tag ships whatever it can sign

- **Status:** Accepted
- **Date:** 2026-12-13
- **Amends:** [ADR 0204](./0204-unsigned-github-releases.md) (points 1 and 2: the separate
  releases repository, and `unsigned` as a manual dispatch input).
- **Decided by:** maintainer, 2026-12-13: "rojan-labs/framepilot is now public and should itself
  be used for releases, so drop the separate rojan-labs/framepilot-releases repo", plus "let a
  v* tag push build unsigned when signing secrets are absent instead of failing".

## Context

ADR 0204 shipped unsigned releases from a second, public repository because the source
repository was private: a client cannot read an update feed it cannot see. That repository is
now public, so the second one exists only to be kept in step — its name is baked into every
installer, and a feed URL that drifts strands every installed copy.

The same ADR made `unsigned` a `workflow_dispatch` input. A pushed `v*` tag therefore still
failed outright when the signing secrets were absent, which is the only state this project has
ever been in. Cutting a release meant knowing to dispatch the workflow manually against the tag
rather than pushing one — a tag push produced nothing but a red run.

A distribution review on 2026-12-13 found four more things that only bite a _downloaded_ copy,
all of them the same shape: a setting that exists only in an environment variable, which a
double-clicked application does not inherit.

## Decision

1. **This repository is the release repository.** `RELEASE_REPO` defaults to
   `github.repository`, and the feed baked into a local `dist` is
   `https://github.com/rojan-labs/framepilot/releases/latest/download`. Publishing here needs no
   extra token: the workflow's own `GITHUB_TOKEN` has `contents: write`. The variable survives
   for a fork that wants to publish elsewhere, and `RELEASE_REPO_TOKEN` is read only then.

2. **A run resolves its signing mode from the credentials it has.** The build step checks the
   certificates actually present on the runner and publishes `SIGN_MODE` for the verification
   steps: `signed` verifies the real signature (and Windows Authenticode), `unsigned` verifies
   the ad-hoc macOS seal and attaches the Gatekeeper/SmartScreen release notes. `unsigned: true`
   still forces an unsigned build where certificates exist. **A tag push always produces a
   release.** The reasoning: the maintainer has no certificates, a release nobody can download
   is worse than one macOS asks about once, and the thing that must never be silent — that a
   build is unsigned — is already loud in the release notes, on the download page and in the
   run's own warning.

3. **Anything a packaged app needs is baked into the build, not read from the environment.**
   ADR 0204 did this for the Dodo product id. It now also covers the Capability Pack catalog URL
   (`extraMetadata.framepilotCapabilityPacks.catalogUrl`, from the repository variable
   `CAPABILITY_PACK_CATALOG_URL`): a release with root keys aboard and no catalog URL could
   install no pack at all. The environment stays a fallback here, unlike the product id — the
   URL only decides _where_ a catalog is fetched, and the Ed25519 root signature decides whether
   it may be trusted, so there is nothing to lock down and a dev build keeps its staging
   override.

4. **A privacy feature gets a control the user can reach.** The local crash/event log was opt-in
   through `FRAMEPILOT_TELEMETRY=1` and nothing else, so on an installed copy it could not be
   switched on at all. **Settings → Privacy** now owns it, stored in `telemetry-preference.json`;
   the variable remains the default for a machine that has never chosen, and the stored choice
   wins so a stray `.env` cannot re-enable a log someone turned off. The crash handlers are
   registered unconditionally and `LocalTelemetry` decides per record, so the switch takes
   effect at once instead of at the next launch.

5. **Provider API keys are encrypted at rest**, with the same `safeStorage` adapter as the
   license record and the ChatGPT token — one `SecretCrypto` port, two stores. A pre-encryption
   `ai-config.json` still loads and is re-encrypted on first read. A value that cannot be
   decrypted reads as "no key" rather than being handed to a provider as ciphertext; that is
   also what the headless harnesses under `apps/desktop/scripts/` now see, so they fall back to
   their environment configuration.

6. **The installer carries its attribution.** `THIRD-PARTY-NOTICES.md` is generated from the
   shipped dependency closure (production `dependencies` only) plus a committed list of the
   non-npm components — Electron, the frozen CPython, ffmpeg, ffprobe, the sticker set — and
   ships as a resource. `pnpm notices:check` fails CI when it is stale.

## Consequences

- One feed, one repository, no second place to publish and no rename hazard.
- A tag push is now the whole release trigger. **The signed path is no longer enforced by a
  failure**, so the release checklist's signing items become the only gate on it: a run whose
  certificates were mis-set ships unsigned with a warning instead of stopping. The macOS
  ad-hoc-seal and Windows Authenticode checks still fail a build whose signature is broken.
- Full licence _texts_ for the engine's Python dependencies are still owed; versions and a PyPI
  pointer ship today (tracked in Phase 8).
- **Reversal:** the signing mode is one `sign_mode` assignment in the workflow. Requiring
  certificates on a tag again is restoring the `::error::` branch that this ADR removed.
