# Shipping setup — every value a human must supply

Everything in this repository builds and tests without any of this. This page is the
complete list of what a maintainer must set **outside** the repository before FramePilot can
be released, licensed, and sold, where each value goes, and what happens if it is missing.

Nothing here is set by CI, by an agent, or by a script. The code reads these; it never
writes them.

> **A missing value almost never fails a build.** Nearly every consumer below fails _open_
> with a `::warning::` in the job log, or _closed_ at runtime in a way the user can see. That
> is deliberate — it is what lets a first release happen before the paid pieces exist — but it
> means the job log, not a red X, is where you find out something was not set. Read the
> warnings on a release run before publishing the draft. The one exception is a
> `CAPABILITY_PACK_MIN_APP_VERSION` (§1.3) that is set but is not semver, which stops a pack
> release outright.

### What a free first release needs

**Nothing on this page.** Push a `v*` tag and the release workflow builds unsigned installers on
a draft release; publish it by hand. Every row below adds one thing on top of that:

| You want                                     | Set                                                                                                                                        |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Paid licences                                | `FRAMEPILOT_DODO_PRODUCT_ID` (§1.1) and the Dodo products (§4). Without it every copy runs unlocked.                                       |
| No Gatekeeper or SmartScreen warning         | The signing certificates (§3) and their secrets (§1.1). They cost money; the app and its add-ons work without them.                        |
| Add-ons (Capability Packs) users can install | The free pack setup in §5: one variable `CAPABILITY_PACK_ROOT_KEYS`, one secret `CAPABILITY_PACK_CATALOG_SIGNING_KEY`, one committed file. |

---

## 1. GitHub repository variables and secrets

These live at **Settings → Secrets and variables → Actions** in `rojan-labs/FramePilot` —
all but §1.2, which is set in Vercel instead. The two tabs on that GitHub page are different: **Variables** are visible to anyone who can read the
repository's logs, **Secrets** are write-only and masked. Put a value in the tab this table
names. A product id or a public key is not a secret, and storing it as one only makes it
harder to see what a build was configured with.

### 1.1 Desktop release — `release.yml`

| Name                          | Tab       | Value                                                                                                 | Required                   | Missing means                                                                    |
| ----------------------------- | --------- | ----------------------------------------------------------------------------------------------------- | -------------------------- | -------------------------------------------------------------------------------- |
| `FRAMEPILOT_DODO_PRODUCT_ID`  | Variables | The Dodo product id the desktop app validates license keys against (§4)                               | For a paid release         | The build runs with **no license check at all**: every copy behaves as activated |
| `FRAMEPILOT_DODO_ENVIRONMENT` | Variables | `live`, or `test` while rehearsing                                                                    | No (defaults to `live`)    | Keys are verified against Dodo's live environment                                |
| `CAPABILITY_PACK_ROOT_KEYS`   | Variables | The **public** root-key JSON the ceremony in §5 writes                                                | For add-ons                | The app installs no Capability Packs; every pack proposal fails closed           |
| `CAPABILITY_PACK_CATALOG_URL` | Variables | Public read URL of the signed pack catalog                                                            | No                         | Defaults to this repository's `capability-packs-catalog` release (§1.3)          |
| `MAC_CERT_P12`                | Secrets   | Base64 of the Developer ID Application `.p12` (§3)                                                    | For a signed macOS build   | macOS builds unsigned; users must clear quarantine by hand                       |
| `MAC_CERT_PASSWORD`           | Secrets   | The `.p12` export password                                                                            | With `MAC_CERT_P12`        | —                                                                                |
| `CSC_NAME`                    | Secrets   | The identity name, e.g. `Developer ID Application: … (TEAMID)`; also drives the engine's deep-signing | With `MAC_CERT_P12`        | The Python engine inside the bundle is left unsigned                             |
| `APPLE_ID`                    | Secrets   | The Apple account email used for notarization                                                         | For notarization           | The app is signed but not notarized, so Gatekeeper still warns                   |
| `APPLE_APP_SPECIFIC_PASSWORD` | Secrets   | An app-specific password from appleid.apple.com                                                       | With `APPLE_ID`            | —                                                                                |
| `APPLE_TEAM_ID`               | Secrets   | The 10-character Apple team id                                                                        | With `APPLE_ID`            | —                                                                                |
| `WIN_CSC_LINK`                | Secrets   | Base64 of the Windows code-signing `.pfx` (§3)                                                        | For a signed Windows build | SmartScreen warns on first run until the download earns reputation               |
| `WIN_CSC_KEY_PASSWORD`        | Secrets   | The `.pfx` password                                                                                   | With `WIN_CSC_LINK`        | —                                                                                |

**Not needed here.** `RELEASE_REPO` and `RELEASE_REPO_TOKEN` are both **unnecessary now**.
Releases are published to this repository by the workflow's own `GITHUB_TOKEN`, so
`RELEASE_REPO` defaults to `rojan-labs/FramePilot` and the token is read only when a fork
overrides `RELEASE_REPO` to publish somewhere else (ADR 0205). Leave both unset.

### 1.2 Website — Vercel, not this repository

The website is built and deployed by **Vercel**, through Vercel's own Git integration. Its
settings therefore live in the Vercel project, **not** in GitHub repository variables, and
nothing in this table goes on the GitHub settings page.

Set these as environment variables in the Vercel project (Settings → Environment Variables):

| Name                                  | Value                                                        | Required              | Missing means                                                                                                                                          |
| ------------------------------------- | ------------------------------------------------------------ | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `NEXT_PUBLIC_SITE_URL`                | The site's canonical origin, e.g. `https://framepilot.app`   | On any domain you own | Falls back to `https://framepilot.app`, so on any other domain the canonical URLs, `rss.xml`, and the checkout return link all point at the wrong host |
| `NEXT_PUBLIC_DODO_PRODUCT_ID_MONTHLY` | Dodo product id for the monthly subscription                 | For checkout          | The monthly buy button has nowhere to go                                                                                                               |
| `NEXT_PUBLIC_DODO_PRODUCT_ID_ANNUAL`  | Dodo product id for the annual subscription                  | For checkout          | As above, for annual                                                                                                                                   |
| `NEXT_PUBLIC_DODO_ENVIRONMENT`        | `live`, or `test` to use Dodo's test checkout host           | No                    | Live checkout                                                                                                                                          |
| `NEXT_PUBLIC_DEMO_YOUTUBE_ID`         | Video id for the landing-page demo                           | No                    | The demo slot renders without a video                                                                                                                  |
| `DODO_PAYMENTS_API_KEY`               | Dodo API key, **build-time only**, used to fetch live prices | No                    | Prices fall back to the committed `pricing.generated.ts`                                                                                               |

The API key is read during `prebuild` on the build machine and never reaches the browser. Do not
put it in a `NEXT_PUBLIC_*` variable, which would publish it in the static bundle.

A custom domain is a Vercel setting too (Project → Domains), not a `CNAME` file in the export.

### 1.3 Capability Pack publishing — `capability-pack-release.yml`

Only needed once add-ons ship. Everything is free: packs and the catalog are hosted on this
repository's own GitHub Releases (ADR 0206), so there is no bucket, CDN or domain to set up.

| Name                                  | Tab       | Value                                                                          | Required                                                                      |
| ------------------------------------- | --------- | ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------- |
| `CAPABILITY_PACK_ROOT_KEYS`           | Variables | The same **public** root-key JSON as §1.1 (one variable serves both workflows) | Yes; the catalog must verify against it before anything is published          |
| `CAPABILITY_PACK_CATALOG_SIGNING_KEY` | Secrets   | The whole PEM file of the **delegated** CI key from §5, never the root         | Yes; without it the run builds packs but publishes nothing                    |
| `CAPABILITY_PACK_MIN_APP_VERSION`     | Variables | Oldest app version allowed to install packs released by a tag push, as semver  | No; defaults to `0.0.0` (any version). A value that is not semver fails a run |
| `CAPABILITY_PACK_CATALOG_URL`         | Variables | Only if the catalog lives somewhere other than this repository's releases      | No                                                                            |

Plus one **committed** file, not a setting: `packages/capability-packs/trust/catalog-delegation.json`,
the public certificate in which the offline root vouches for the CI key (§5). The workflow reads
the CI key's id from it.

The Apple and Windows signing secrets from §1.1 are used for packs too when they exist, and are
**optional**: without them a macOS pack is ad-hoc signed and the signed catalog pins the sha256 of
its program, which the app checks before running it. Windows pack builds are not proven yet.

`capability-pack-catalog-refresh.yml` re-signs the live catalog every Monday with the same secret,
because a catalog expires after 30 days. It needs nothing extra.

**No longer read** (remove them if you set them): `CAPABILITY_PACK_CDN_ACCESS_KEY_ID`,
`CAPABILITY_PACK_CDN_SECRET_ACCESS_KEY`, `CAPABILITY_PACK_CDN_BUCKET`,
`CAPABILITY_PACK_CDN_ENDPOINT`, `CAPABILITY_PACK_CDN_REGION`, `CAPABILITY_PACK_ARTIFACT_BASE_URL`,
`CAPABILITY_PACK_CATALOG_LATEST_KEY`. `CAPABILITY_PACK_CATALOG_KEY_ID` is read only in the legacy
setup where the CI key is itself a root and no delegation file is committed.

### 1.4 Evaluation workflows (optional, never required to ship)

`mission-nightly.yml` reads `ANTHROPIC_API_KEY`, `DEEPSEEK_API_KEY`, `GOOGLE_API_KEY` and
`PEXELS_API_KEY` as secrets, plus `MISSION_DESKTOP_RUNNER` as a variable naming a
self-hosted runner with a display. `foundation-real-eval.yml` reads `GOOGLE_API_KEY`.
Without them those runs skip; nothing else is affected.

---

## 2. Website hosting

Nothing to do in this repository. Vercel builds and deploys the site from its own Git
integration; the variables are in §1.2 and a custom domain is a Vercel project setting.

**Do not turn on GitHub Pages for the website.** A project Pages site is served under
`/<repo>/`, and this export hardcodes root-absolute paths, so every stylesheet, font and image
404s there unless Next is also built with a matching `basePath` and `assetPrefix`. Two hosts
publishing one site also means one of them is always stale.

---

## 3. Code-signing certificates

Neither certificate can be obtained from inside this repository, and neither is cheap or
instant. A release can ship unsigned in the meantime; the README tells users how to get past
Gatekeeper and SmartScreen.

**macOS** — a _Developer ID Application_ certificate from a paid Apple Developer account
(about USD 99/year). Export it from Keychain Access as a `.p12`, then
`base64 -i cert.p12 | pbcopy` and paste into `MAC_CERT_P12`. Notarization needs the three
`APPLE_*` values as well; signing without notarizing still leaves a Gatekeeper warning, so
treat them as one unit of work.

**Windows** — an OV or EV code-signing certificate from a commercial CA. OV is cheaper but
earns SmartScreen reputation slowly; EV is trusted immediately and usually requires a
hardware token, which a GitHub-hosted runner cannot read. If you buy EV, expect to sign on a
self-hosted runner or by hand.

Until both exist, every tagged build is unsigned and says so in its job summary and release
notes.

---

## 4. Dodo Payments dashboard

Create **two products** — one monthly, one annual — because a Dodo product carries exactly
one price. Their ids become `NEXT_PUBLIC_DODO_PRODUCT_ID_MONTHLY` and
`NEXT_PUBLIC_DODO_PRODUCT_ID_ANNUAL` for the website, and the id the desktop app validates
against becomes `FRAMEPILOT_DODO_PRODUCT_ID`.

Rehearse in test mode first: set every `*_ENVIRONMENT` value to `test`, buy a licence
through the test checkout, activate it in a real build, and confirm the 30-day offline grace
behaves. Then switch to `live`.

The dashboard walkthrough for the real account lives in the maintainer's local,
git-ignored `PAYMENTS_SETUP.md`. [`../guides/website-and-licensing.md`](../guides/website-and-licensing.md)
explains how the code behaves once the dashboard is set up.

---

## 5. Capability Pack keys (free, about ten minutes, once a year)

Two Ed25519 keys and one public file. The full ceremony, and why each rule exists, is in
[`distribution.md`](distribution.md) §3. Run these from the repository root on your own computer,
ideally with the network off for step 2; `fp-pack` is the pack command-line tool:

```bash
pnpm --filter @framepilot/capability-packs build
alias fp-pack='node packages/capability-packs/dist/node/release-cli.js'
```

1. **Pick a safe place for the root.** A USB stick or an encrypted disk image you keep offline,
   below `/Volumes/OFFLINE`. Never this repository, never CI, never a shared password manager.
2. **Make the root key.** Writes the private half (mode 600, refuses to overwrite) and the public
   JSON; nothing secret is printed.
   ```bash
   fp-pack generate-root-key framepilot.root.2026 \
     /Volumes/OFFLINE/framepilot-root-2026.pem \
     apps/desktop/build/capability-pack-root-keys.json
   ```
3. **Make the CI key.** Its private half becomes a GitHub secret; keep a copy next to the root.
   ```bash
   fp-pack generate-signing-key framepilot.ci.2026 \
     /Volumes/OFFLINE/framepilot-ci-2026.pem /Volumes/OFFLINE/framepilot-ci-2026.pub.pem
   ```
4. **Let the root vouch for the CI key** for up to 400 days. This writes the public certificate.
   ```bash
   mkdir -p packages/capability-packs/trust
   fp-pack delegate /Volumes/OFFLINE/framepilot-root-2026.pem framepilot.root.2026 \
     framepilot.ci.2026 /Volumes/OFFLINE/framepilot-ci-2026.pub.pem 365 \
     packages/capability-packs/trust/catalog-delegation.json
   ```
5. **Set and commit.**
   - Variable `CAPABILITY_PACK_ROOT_KEYS`: the whole contents of
     `apps/desktop/build/capability-pack-root-keys.json` (public; that file stays git-ignored).
   - Secret `CAPABILITY_PACK_CATALOG_SIGNING_KEY`: the whole contents of
     `/Volumes/OFFLINE/framepilot-ci-2026.pem`, including the `BEGIN` and `END` lines.
   - Commit `packages/capability-packs/trust/catalog-delegation.json`. It is public by design.
6. **Unplug the root.** It is needed again only to renew the certificate (step 4, before it
   expires) or to replace a leaked CI key (steps 3 to 5 with a new id).

Then release a pack: push a tag such as `capability-pack/tracking-lite/v1.0.0` (the version must
match the pack's manifest), or run **Capability Pack — Release** from the Actions tab. An app built
**after** `CAPABILITY_PACK_ROOT_KEYS` was set lists the pack under Settings → Storage → Available
add-ons. A build made before has no root key and can install nothing.

---

## 6. Files that are never committed

| Path                                                | What it is                                       | How to get it                                                  |
| --------------------------------------------------- | ------------------------------------------------ | -------------------------------------------------------------- |
| `.env`                                              | Local development configuration                  | Copy `.env.example` and fill in what you need                  |
| `apps/desktop/build/capability-pack-root-keys.json` | Public pack root keys for a local packaged build | Written by the ceremony in §5                                  |
| Any `.pem` from §5                                  | The root and CI private keys                     | Kept offline; the CI one is also the secret in §1.3            |
| `apps/desktop/build/THIRD-PARTY-NOTICES.md`         | Notices shipped inside the app                   | Generated by `pnpm --filter @framepilot/desktop build:notices` |
| `PAYMENTS_SETUP.md`                                 | The real Dodo account walkthrough                | Maintainer's own notes                                         |

---

## 7. Before calling a release good

CI covers none of this, and it is where real bugs surface. Install from the built artifact on
a machine that has never built FramePilot, per platform:

- **macOS (arm64 and x64)** — install from the dmg, follow the README's quarantine step for
  an unsigned build, confirm the Python engine starts and a render completes.
- **Windows x64** — run the NSIS installer as a non-admin user, confirm the per-user install
  location and that the bundled `ffmpeg`/`ffprobe` resolve.
- **Linux x64** — AppImage and deb. Confirm that where libsecret is absent, provider keys
  stay readable in plaintext rather than vanishing.

On each platform: activate a licence, add a provider key, restart, confirm the key survives,
then switch **Settings → Privacy** off and confirm the diagnostics log stops growing.

Only then publish the draft release.
