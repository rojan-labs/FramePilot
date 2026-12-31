# Distribution runbook — update feed, pack catalog, rollback

How a built FramePilot actually reaches a paying user, and what to do when that
goes wrong. The [release runbook](./release.md) covers versioning and changelog;
this covers the two things users depend on after they have bought the app: the
**desktop update feed** and the **Capability Pack catalog**.

Both are trust surfaces. A user's installed app believes what these say, so a
mistake here is not a bad release — it is a bad release that cannot be fixed by
shipping a better one, because the client is stuck on whatever the broken
artifact told it.

The variables, secrets, and keys this runbook assumes are set are listed once, with their
destinations, in [`shipping-setup.md`](./shipping-setup.md).

---

## 1. The two channels, and why they are separate

|               | Update feed                                         | Pack catalog                                     |
| ------------- | --------------------------------------------------- | ------------------------------------------------ |
| Serves        | Desktop installers + `stable*.yml`                  | Signed pack releases + artifacts                 |
| Trusted via   | HTTPS + electron-updater's sha512                   | HTTPS + **Ed25519 catalog signature**            |
| Client reads  | The `generic` URL baked into `electron-builder.yml` | `FRAMEPILOT_CAPABILITY_PACK_CATALOG_URL`         |
| Outage impact | No updates; installed app unaffected                | No new pack installs; installed packs unaffected |

Neither can disable an app that is already working. That is deliberate: a
catalog outage must never turn into an editor outage.

**The feed is this repository's own releases page** (ADR 0205, amending ADR 0204): the source
repository is public, so a client reads it anonymously and there is no second repository to keep
in step. `RELEASE_REPO` defaults to the repository the workflow runs in. The app reads
`https://github.com/<RELEASE_REPO>/releases/latest/download/stable*.yml`, which GitHub resolves to
the newest **published** release; drafts and pre-releases are invisible to it. The app downloads and
installs an update when the user asks (ADR 0222). On macOS it takes only the version from the feed and
checks the zip against the release's `SHA256SUMS-macOS-*.txt`.

---

## 2. Feed setup (once)

1. Nothing to create: releases are published to this repository, and the workflow's own token
   has the `contents: write` it needs. Only a fork publishing somewhere else sets the variable
   `RELEASE_REPO` and the secret `RELEASE_REPO_TOKEN` (a fine-grained token with Contents read
   and write on that repository alone).
2. The feed URL is baked into every installer. The release workflow derives it from
   `RELEASE_REPO`; renaming the repository later strands every installed client unless GitHub's
   rename redirect still covers it. Decide once.
3. A tagged run **resolves** its signing mode (ADR 0205): with certificates it builds signed and
   verifies the signature, without them it builds unsigned, attaches
   `.github/release-notes-unsigned.md` and warns in the log. A tag push therefore always
   produces a draft release; what it does not do is tell you the release was meant to be signed,
   so the signing items in the release checklist are the gate on that.

### Verifying before you publish

```bash
pnpm release:check-feed --dir apps/desktop/release --version 1.2.3
pnpm release:check-installer --dir apps/desktop/release
```

The first refuses a feed naming a missing file, a wrong hash, a wrong size, or a
version that is not the one being released. The second refuses an installer
carrying a Capability Pack payload (ONNX weights, OpenCV, a pack worker) — the
ADR 0114 line, checked mechanically because a leak is otherwise silent.

Both run in CI on every build, including manual ones.

The installer also carries `THIRD-PARTY-NOTICES.md` (ADR 0205), generated from the shipped
dependency closure plus `scripts/third-party-bundled.json`. `pnpm notices:check` runs in CI and
fails when a shipped dependency changed without the file being regenerated — most of the licenses
involved permit redistribution only together with their notice, and a missing one is silent.

The installer also carries the **packaged sticker set** (plan/elements EL6b, ADR 0191):
`desktop:dist` runs `build:elements`, which encodes the 1,344 stickers the renderer does not ship
from the pinned Fluent Emoji commit into `apps/desktop/elements-packaged` (about 32 MiB, with a
`manifest.json` of what it wrote), and `check:elements`, which refuses a set missing a sticker,
holding a file that does not match its manifest, lacking the licence, or over its 40 MB budget.
The first build downloads the pinned upstream files into `~/.cache/framepilot/elements/<commit>`
and takes a few minutes; CI caches both folders by the lockfile's hash. A local unsigned macOS
arm64 DMG with the set measured 374.0 MiB (2026-09-26), inside the 400 MiB budget.

> **How the payload check earns its keep.** The engine is a PyInstaller bundle,
> and PyInstaller absorbs whatever is importable in the environment it builds
> in — not only what is declared. A developer who installs a pack's `cv` extra
> into the engine venv and then builds locally gets an installer with OpenCV
> inside `Resources/engine/_internal/cv2/`, with no error and no lockfile
> change. The first run of this check found exactly that in a stale local build.
> CI builds from the lock and is clean; local builds are the risk.

---

## 3. Catalog root key ceremony (once, and rarely again)

The root key is the trust anchor for every pack a user will ever install.

```bash
pnpm --filter @framepilot/capability-packs exec node dist/node/release-cli.js \
  generate-root-key framepilot.root.2026 \
  /Volumes/OFFLINE/framepilot-root-2026.pem \
  apps/desktop/build/capability-pack-root-keys.json
```

Rules, in order of how badly breaking them ends:

1. **The private key never touches CI, this repository, or a shared password
   manager.** Generate it on a machine that is offline, keep it on removable
   media or an HSM. A root that has been in a CI log is burned.
2. **It is never printed.** The command writes it `0600` and refuses to
   overwrite an existing file, because silently replacing a root invalidates
   every catalog already signed and every installed pack's trust chain.
3. The **public** half goes to `apps/desktop/build/capability-pack-root-keys.json`,
   which is git-ignored and packaged into the build by glob. A build without it
   ships with no trust and **every pack proposal fails closed** — safe, but the
   app can install no packs at all. That is the correct failure direction, and
   it is also why a production build must have this file.
4. Day-to-day signing uses a **delegated CI key** the root vouches for in a
   _delegation certificate_ (ADR 0206). The root then only signs certificates, about
   once a year:

```bash
fp-pack generate-signing-key framepilot.ci.2026 \
  /Volumes/OFFLINE/framepilot-ci-2026.pem /Volumes/OFFLINE/framepilot-ci-2026.pub.pem
fp-pack delegate /Volumes/OFFLINE/framepilot-root-2026.pem framepilot.root.2026 \
  framepilot.ci.2026 /Volumes/OFFLINE/framepilot-ci-2026.pub.pem 365 \
  packages/capability-packs/trust/catalog-delegation.json
fp-pack verify-catalog <signed-catalog.json> apps/desktop/build/capability-pack-root-keys.json
```

(`fp-pack` is `node packages/capability-packs/dist/node/release-cli.js` after
`pnpm --filter @framepilot/capability-packs build`.) The certificate is public and
committed; it travels inside every catalog CI signs, so a fresh install holding only
the root public key can check it. The CI key's private PEM is the secret
`CAPABILITY_PACK_CATALOG_SIGNING_KEY`. Exact settings: [`shipping-setup.md`](./shipping-setup.md) §5.

### Rotation

Make a new CI key with a new id, sign a new delegation certificate for it, commit
the file and replace the secret. The next catalog carries the new certificate and
clients switch to it. Renew the certificate before it expires the same way (the
key may stay). `FileCapabilityPackCatalogTrust` accepts a certificate only from a
root, refuses a delegate that tries to delegate further, refuses a root-signed
catalog that carries a certificate, and rejects a delegate that shadows a root id.
Rotation is therefore a normal catalog publish, not a client update.

A root-signed catalog that lists `delegatedKeys` still works as before; the
certificate path exists so the root never has to sign a full catalog.

---

## 4. Publishing a release

1. Tag `v1.2.3` and let `.github/workflows/release.yml` build all four targets.
2. CI runs the installer-payload check and the feed check on each target.
3. Artifacts land on a **draft** GitHub Release for human review.
4. Smoke-test per [`../guides/release-checklist-v1.md`](../guides/release-checklist-v1.md).
5. Publish the draft. That is the moment installed apps see the new version: the feed URL
   resolves against the latest published release only.

---

## 5. Rollback

### Desktop update feed

Auto-update has no "undo": clients that already updated have the new build. So
rollback is **roll forward to a known-good build with a higher version**.

1. Re-tag the last good tree as a new patch version (`1.2.4` reverting to
   `1.2.2`'s content). Never re-publish `1.2.2`'s feed — clients on `1.2.3` will
   not downgrade, and a lower version in the feed silently strands them.
2. Publish normally. Because installers are immutable and content-addressed by
   name, nothing already downloaded is affected.

### Pack catalog

Packs have a real rollback path, because the catalog is a statement rather than
a push:

```bash
framepilot-pack rollback <signed-catalog.json> <rollback.json> <key.pem> <key-id> <out.json> \
  [packages/capability-packs/trust/catalog-delegation.json]
```

Upload the output as `catalog.json` on the `capability-packs-catalog` release
(`gh release upload capability-packs-catalog out.json#catalog.json --clobber` after
renaming it), or rerun the release workflow with the pack list trimmed.

This re-signs a catalog restricted to a set of `releaseDigests`. Semantics that
matter:

- a delisted pack **remains usable** by projects that already have it — the
  catalog can revoke future acquisition, never mutate local bytes;
- pack updates are side-by-side and reversible while any project or rollback
  lease pins the old version;
- a security revocation is explicit and signed, disables execution, preserves
  project data, and reports affected projects.

---

## 6. Incidents

| Symptom                                 | Likely cause                                                                                     | Action                                                                          |
| --------------------------------------- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------- |
| Clients report update failures          | Feed names a file that failed to upload                                                          | Re-run publish; `pnpm release:check-feed` locally against the release dir       |
| "Update available" on every launch      | the published feed's version is not the tag's                                                    | `pnpm release:check-feed --version` against the release dir                     |
| Packs stop installing, app fine         | Catalog expired (weekly refresh disabled after 60 quiet days), or delegation certificate expired | Run **Capability Pack — Catalog refresh**; renew the certificate per §3         |
| `catalog_invalid` / `signature_invalid` | Catalog signed by an untrusted key                                                               | Confirm the build's packaged root keys match the signing key                    |
| A pack must be pulled                   | Bad weights, licence issue, security                                                             | `rollback` to the last good digests; installed copies keep working              |
| Installer suddenly much larger          | Pack payload leaked into the base app                                                            | `pnpm release:check-installer` names the file; fix the import or resource entry |

Corrupt trust state on a client is quarantined and fails closed rather than
resetting the chain — a user in that state cannot install packs, but their
projects, editing and rendering are untouched.

---

## 7. Preconditions this runbook assumes

- **Code signing is optional** (ADR 0204, ADR 0206). The app ships unsigned until
  certificates exist; users clear Gatekeeper/SmartScreen once, and later versions
  install from inside the app (ADR 0222). Packs need no certificate: a pack's
  program is pinned by sha256 in the signed catalog (`executableTrust:
catalog_digest`), and macOS payloads are ad-hoc signed so Apple Silicon runs them.
- **Pack hosting is this repository's GitHub Releases** (ADR 0206): one prerelease
  per pack version, and the live catalog on the `capability-packs-catalog`
  prerelease. Prereleases never become "latest", so they never touch the app's
  update feed. A single asset must be under 2 GiB.
- **A root key and a delegation certificate**, per §3.
- **A Dodo Payments product id**, the repository variable
  `FRAMEPILOT_DODO_PRODUCT_ID` the release workflow bakes into the app, but only
  for a paid release: without it the app runs unlicensed (`license-service.ts`
  treats an unconfigured product as unlocked). A packaged app never reads it from
  the user's environment.
