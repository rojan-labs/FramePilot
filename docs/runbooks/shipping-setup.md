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
> warnings on a release run before publishing the draft. The one exception is
> `CAPABILITY_PACK_MIN_APP_VERSION` (§1.3), which stops a tag-triggered pack release outright.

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
| `CAPABILITY_PACK_ROOT_KEYS`   | Variables | The **public** root-key JSON printed by the ceremony in §5                                            | For add-ons                | The app installs no Capability Packs; every pack proposal fails closed           |
| `CAPABILITY_PACK_CATALOG_URL` | Variables | Public read URL of the signed pack catalog                                                            | For add-ons                | The app has nowhere to look for a pack                                           |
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

Only needed once add-ons ship. It reuses the signing secrets from §1.1 and adds:

| Name                                    | Tab       | Value                                                                                    | Required                                                                                                                |
| --------------------------------------- | --------- | ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `CAPABILITY_PACK_CATALOG_SIGNING_KEY`   | Secrets   | The **delegated** signing key, not the root (§5)                                         | Yes                                                                                                                     |
| `CAPABILITY_PACK_CDN_ACCESS_KEY_ID`     | Secrets   | Object-storage access key id                                                             | Yes                                                                                                                     |
| `CAPABILITY_PACK_CDN_SECRET_ACCESS_KEY` | Secrets   | Object-storage secret                                                                    | Yes                                                                                                                     |
| `CAPABILITY_PACK_CDN_BUCKET`            | Variables | Bucket name                                                                              | Yes                                                                                                                     |
| `CAPABILITY_PACK_CDN_ENDPOINT`          | Variables | S3-compatible endpoint                                                                   | Yes                                                                                                                     |
| `CAPABILITY_PACK_CDN_REGION`            | Variables | Bucket region                                                                            | Yes                                                                                                                     |
| `CAPABILITY_PACK_ARTIFACT_BASE_URL`     | Variables | Public read base URL for pack artifacts                                                  | Yes                                                                                                                     |
| `CAPABILITY_PACK_CATALOG_KEY_ID`        | Variables | Id of the delegated key signing this catalog                                             | Yes                                                                                                                     |
| `CAPABILITY_PACK_CATALOG_LATEST_KEY`    | Variables | The stable object key the catalog URL resolves to; publishing overwrites this one object | No, but without it the digest-addressed catalog uploads and the live pointer is **not** moved, so nothing reaches users |
| `CAPABILITY_PACK_MIN_APP_VERSION`       | Variables | Oldest app version allowed to install these packs, as semver                             | Yes — a tag-triggered run **errors out** if it is unset or not semver                                                   |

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

## 5. Capability Pack root key

A one-time offline ceremony, documented step by step in
[`distribution.md`](distribution.md) §3. In short: generate the root on a machine that is
offline, keep the private half on removable media or an HSM, and never let it reach CI, this
repository, or a shared password manager. The **public** half is what goes into the
`CAPABILITY_PACK_ROOT_KEYS` variable (§1.1) and into the git-ignored
`apps/desktop/build/capability-pack-root-keys.json` for local packaging. Day-to-day catalog
signing uses a time-bounded delegated key, not the root.

---

## 6. Files that are never committed

| Path                                                | What it is                                       | How to get it                                                  |
| --------------------------------------------------- | ------------------------------------------------ | -------------------------------------------------------------- |
| `.env`                                              | Local development configuration                  | Copy `.env.example` and fill in what you need                  |
| `apps/desktop/build/capability-pack-root-keys.json` | Public pack root keys for a local packaged build | Written by the ceremony in §5                                  |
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
