# ADR 0206 — Capability Packs ship free: digest-pinned trust, delegated CI signing, GitHub Releases hosting

- **Status:** Proposed (awaiting maintainer review on its pull request)
- **Date:** 2026-12-14
- **Amends:** [ADR 0114](./0114-on-demand-capability-packs.md) (pack executables required an OS
  code signature), [ADR 0204](./0204-unsigned-github-releases.md) and
  [ADR 0205](./0205-releases-ship-from-this-repository.md) (hosting and the free release path).
- **Asked for by:** maintainer, 2026-12-14: "we need proper implementation for capability packs
  download and things like that", on a setup with no paid certificates, no custom domain and no
  paid hosting.

## Context

The pack system (ADR 0114) had a signed catalog, a resumable downloader, a quarantining installer
and storage policy, but three things kept any pack from ever reaching a user:

1. `CapabilityPackArtifactSchema` required an Apple Team ID on macOS and an Authenticode
   thumbprint on Windows. With no paid certificates, no release record could be written.
2. Publishing assumed an S3-compatible bucket and a CDN: seven variables and secrets, and a bill.
3. The app could install a pack only when a feature asked for a capability. There was no place
   to see what add-ons exist, install one ahead of time, update it, or remove it.

The catalog signature already proves what the publisher meant to ship, byte for byte. A
second, paid signature on the executable adds an identity the user cannot check anyway; what
matters is that the bytes about to run are the bytes the signed catalog names.

## Decision

1. **A new executable-trust kind, `catalog_digest { entrypointSha256 }`.** The release record pins
   the sha256 of the pack's entrypoint inside the Ed25519-signed catalog. Before running a worker,
   the installer streams the extracted entrypoint (a regular file, no symlink) and refuses on any
   mismatch with `executable_untrusted`. Every other file is already covered by the artifact's
   digest and the per-file inventory. `developer_id` and `authenticode` remain valid and are used
   whenever a certificate is configured; a review card says plainly when a pack is not
   code-signed by Apple or Microsoft.
2. **macOS payloads are ad-hoc signed** (`codesign --force --sign -`) when no Developer ID is set,
   because Apple Silicon refuses to run unsigned code at all. Files the app downloads itself carry
   no quarantine attribute or Mark of the Web, so Gatekeeper and SmartScreen do not prompt.
3. **CI never holds the root key.** The offline root signs a _delegation certificate_ — the
   canonical JSON `{purpose: "framepilot.capability-pack.catalog-delegation.v1", key}` — for a
   time-bounded CI key (at most 400 days). The certificate is public and committed at
   `packages/capability-packs/trust/catalog-delegation.json`; it rides inside every signed catalog,
   so a fresh install with nothing but the root public key can verify a delegate-signed catalog.
   A delegate cannot delegate further, cannot shadow a root id, and a root-signed catalog may not
   carry a delegation. Rotation is a new delegation file, not an app update.
4. **Hosting is this repository's GitHub Releases.** Each pack version is a _prerelease_ tagged
   `pack-<pack>-v<version>` holding `<packId>-<version>-<os>-<arch>-<sha256>.zip`; the live catalog
   is `catalog.json` (plus `catalog-<digest>.json` history) on the prerelease
   `capability-packs-catalog`. Prereleases never become "latest", so they cannot displace the
   app's own update feed (`releases/latest/download/stable*.yml`). The app's default catalog URL
   is `https://github.com/<repo>/releases/download/capability-packs-catalog/catalog.json`; it
   follows GitHub's redirect but refuses any non-https hop.
5. **The catalog is re-signed weekly** by `capability-pack-catalog-refresh.yml`, because a catalog
   expires after 30 days and a fresh install refuses an expired one.
6. **Settings → Storage lists the add-ons** the signed catalog offers this computer, with Install,
   Update and Remove. Install goes through the same signed proposal and exact-match approval as
   before; Remove plans the removal of exactly one copy and refuses a copy that a project pins or
   that is running.

## Consequences

- A pack can be released with no money spent: one Ed25519 root (offline), one delegated CI key
  (a repository secret), one public variable.
- The trust a user gets is "this is exactly what the FramePilot root key approved", not "Apple or
  Microsoft know who built this". The review card says so.
- GitHub refuses release assets of 2 GiB or more. `scripts/capability_pack_release.py` fails before
  publishing anything when a pack zip is that large; `visual-describe` (about 2.7 GiB unpacked) is
  likely to hit it and will need splitting or another host.
- If the repository sees no activity for 60 days GitHub disables the weekly refresh, and 30 days
  later the catalog expires: new installs stop until the workflow is run again. Installed packs
  keep working.
- Windows pack builds remain unproven: the build script has never run on a Windows runner and no
  pack has a win32 SBOM yet, so release records cover macOS until that is done.
- The S3/CDN variables (`CAPABILITY_PACK_CDN_*`, `CAPABILITY_PACK_ARTIFACT_BASE_URL`,
  `CAPABILITY_PACK_CATALOG_LATEST_KEY`) are no longer read.
