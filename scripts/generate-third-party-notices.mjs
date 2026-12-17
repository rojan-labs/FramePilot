#!/usr/bin/env node
/**
 * Generate `THIRD-PARTY-NOTICES.md`: the attribution the installer has to carry.
 *
 * WHY: a FramePilot installer redistributes other people's software — the Electron runtime and
 * the npm trees inside the asar, a frozen CPython with the engine's Python dependencies, and
 * ffmpeg/ffprobe binaries. Almost every one of those licenses (MIT, BSD, Apache-2.0, ISC,
 * LGPL/GPL for the media binaries) permits redistribution only *with* its copyright notice and
 * license text. Shipping a build without them is a licensing defect, and it is invisible: the
 * build succeeds and nobody notices until someone asks.
 *
 * Scope is deliberately what SHIPS, not what is installed to develop: the walk starts at the
 * production `dependencies` of the desktop app and the renderer and follows only `dependencies`
 * from there, so the hundreds of build-time-only packages (vitest, eslint, electron-builder) stay
 * out. Components that are not npm packages — the Python engine and the media binaries — come
 * from `scripts/third-party-bundled.json`, which is committed and hand-maintained because
 * nothing in the repository can derive them.
 *
 * Dependency-free on purpose, like `license-scan.mjs`: it has to run in any CI step.
 *
 *   node scripts/generate-third-party-notices.mjs [--out THIRD-PARTY-NOTICES.md] [--check]
 *
 * `--check` regenerates in memory and fails if the committed file is out of date, which is how
 * CI keeps it honest without granting the job write access.
 */
import {
  existsSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const args = process.argv.slice(2);
function option(name, fallback) {
  const index = args.indexOf(`--${name}`);
  if (index === -1) return fallback;
  const value = args[index + 1];
  if (value === undefined || value.startsWith('--')) {
    console.error(`--${name} needs a value`);
    process.exit(1);
  }
  return value;
}
const outPath = resolve(repoRoot, option('out', 'THIRD-PARTY-NOTICES.md'));
const checkOnly = args.includes('--check');

/**
 * The packages whose code reaches a user's machine.
 *
 * `apps/desktop` is the Electron main process (its `dependencies` end up in the asar) and
 * `apps/web-editor` is the renderer (its `dependencies` are bundled by Vite). Workspace
 * packages are followed through, so their own dependencies are collected too.
 */
const SHIPPED_ENTRY_POINTS = ['apps/desktop', 'apps/web-editor'];

/** File names a package may put its license text in. */
const LICENSE_FILES = [
  'LICENSE',
  'LICENSE.md',
  'LICENSE.txt',
  'LICENCE',
  'LICENCE.md',
  'LICENCE.txt',
  'License',
  'license',
  'license.md',
  'COPYING',
  'COPYING.md',
  'NOTICE',
  'NOTICE.md',
];

/** Read and parse one package.json, or null. */
function readManifest(dir) {
  try {
    return JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  } catch {
    return null;
  }
}

/** The license id a manifest declares, in any of the shapes npm has allowed over the years. */
function licenseOf(manifest) {
  if (typeof manifest.license === 'string') return manifest.license;
  if (typeof manifest.license?.type === 'string') return manifest.license.type;
  if (Array.isArray(manifest.licenses) && typeof manifest.licenses[0]?.type === 'string') {
    return manifest.licenses.map((entry) => entry.type).join(' OR ');
  }
  return '';
}

/** The package's own license text, when it ships one. */
function licenseTextOf(dir) {
  for (const name of LICENSE_FILES) {
    const candidate = join(dir, name);
    try {
      if (statSync(candidate).isFile()) {
        // Upstream license files are checked in with whatever endings their authors used, and
        // several ship CRLF. `.gitattributes` stores this repository's text with LF, so emitting
        // CRLF here would make the committed file and a freshly generated one differ byte for
        // byte on every checkout and fail `notices:check`. Normalise as we read.
        const text = readFileSync(candidate, 'utf8').replace(/\r\n?/gu, '\n').trim();
        if (text !== '') return text;
      }
    } catch {
      // Not this name; try the next.
    }
  }
  return null;
}

/**
 * Resolve a dependency the way Node would from `fromDir`: the nearest `node_modules` holding it,
 * walking up to the repository root. pnpm's layout puts every package's own dependencies in its
 * own `node_modules`, so this follows the real graph rather than guessing at a flat tree.
 */
function resolvePackage(fromDir, name) {
  let dir = fromDir;
  for (;;) {
    const candidate = join(dir, 'node_modules', name);
    if (existsSync(join(candidate, 'package.json'))) return realpathSync(candidate);
    const parent = dirname(dir);
    if (parent === dir || !dir.startsWith(repoRoot)) return null;
    if (dir === repoRoot) return null;
    dir = parent;
  }
}

/** Every shipped package, keyed by `name@version`. */
function collectShipped() {
  const collected = new Map();
  const visited = new Set();
  const missing = new Set();

  const walk = (dir, isWorkspaceRoot) => {
    const real = realpathSync(dir);
    if (visited.has(real)) return;
    visited.add(real);
    const manifest = readManifest(real);
    if (manifest === null) return;

    // A workspace package is FramePilot's own code: its dependencies ship, it does not.
    const own = typeof manifest.name === 'string' && manifest.name.startsWith('@framepilot/');
    if (!own && !isWorkspaceRoot) {
      collected.set(`${manifest.name}@${manifest.version}`, {
        name: manifest.name,
        version: manifest.version,
        license: licenseOf(manifest) || '(none declared)',
        homepage: typeof manifest.homepage === 'string' ? manifest.homepage : '',
        text: licenseTextOf(real),
      });
    }

    for (const dependency of Object.keys(manifest.dependencies ?? {})) {
      const resolved = resolvePackage(real, dependency);
      if (resolved === null) missing.add(dependency);
      else walk(resolved, false);
    }
  };

  for (const entry of SHIPPED_ENTRY_POINTS) walk(join(repoRoot, entry), true);
  return { packages: collected, missing };
}

/** Electron itself, plus anything else that ships without being a production dependency. */
function readBundledComponents() {
  const file = join(repoRoot, 'scripts', 'third-party-bundled.json');
  const parsed = JSON.parse(readFileSync(file, 'utf8'));
  if (!Array.isArray(parsed.components)) {
    throw new Error('third-party-bundled.json must hold a "components" array');
  }
  return parsed.components;
}

/**
 * The engine's Python dependencies, read from `uv.lock`.
 *
 * Versions and names only: the lock records no license, and the wheels are not installed in
 * every checkout, so a license id here would be a guess. Each entry points at PyPI, where the
 * authoritative license text for that exact version lives. Full texts for these are a known gap
 * (plan Phase 8), not an oversight.
 */
function readPythonPackages() {
  const lock = readFileSync(join(repoRoot, 'uv.lock'), 'utf8');
  const packages = [];
  for (const block of lock.split(/^\[\[package\]\]$/mu).slice(1)) {
    const name = /^name = "([^"]+)"/mu.exec(block)?.[1];
    const version = /^version = "([^"]+)"/mu.exec(block)?.[1];
    // Only wheels fetched from an index ship; the workspace member is FramePilot's own engine.
    if (name === undefined || version === undefined) continue;
    if (name === 'framepilot-engine' || name === 'framepilot') continue;
    if (!/source = \{ registry/u.test(block)) continue;
    packages.push({ name, version });
  }
  return packages.sort((a, b) => a.name.localeCompare(b.name));
}

function render({ packages, missing }, bundled, python) {
  const sorted = [...packages.values()].sort((a, b) => a.name.localeCompare(b.name));
  const lines = [];
  lines.push('# Third-party notices');
  lines.push('');
  lines.push(
    'FramePilot is distributed as an installer that contains software written by other people.',
    'This file lists that software and reproduces its license notices, as those licenses require.',
    'It is GENERATED — run `pnpm notices:generate` after changing a shipped dependency; do not',
    'edit it by hand.',
  );
  lines.push('');
  lines.push(
    'Scope: the Electron main process and renderer bundles (npm `dependencies` only — build-time',
    'tooling is not shipped and is not listed), the components bundled by the packaging step, and',
    "the frozen Python engine's dependencies.",
  );
  lines.push('');
  lines.push('## Bundled components');
  lines.push('');
  for (const component of bundled) {
    lines.push(`### ${component.name}${component.version ? ` ${component.version}` : ''}`);
    lines.push('');
    lines.push(`- License: ${component.license}`);
    if (component.homepage) lines.push(`- Home: ${component.homepage}`);
    if (component.notice) lines.push(`- ${component.notice}`);
    lines.push('');
  }
  lines.push(`## npm packages (${sorted.length})`);
  lines.push('');
  lines.push('| Package | Version | License |');
  lines.push('| --- | --- | --- |');
  for (const pkg of sorted) {
    lines.push(`| ${pkg.name} | ${pkg.version} | ${pkg.license} |`);
  }
  lines.push('');
  lines.push(`## Python packages in the engine bundle (${python.length})`);
  lines.push('');
  lines.push(
    'Each is distributed under the license published with that exact version on PyPI',
    '(`https://pypi.org/project/<name>/<version>/`).',
  );
  lines.push('');
  lines.push('| Package | Version |');
  lines.push('| --- | --- |');
  for (const pkg of python) lines.push(`| ${pkg.name} | ${pkg.version} |`);
  lines.push('');
  lines.push('## License texts');
  lines.push('');
  lines.push(
    'Reproduced verbatim from each package as published. Packages that ship no license file of',
    'their own are listed in the table above with the license they declare.',
  );
  lines.push('');
  for (const pkg of sorted) {
    if (pkg.text === null) continue;
    lines.push(`### ${pkg.name}@${pkg.version}`);
    lines.push('');
    lines.push('```text');
    lines.push(pkg.text.replace(/```/gu, "'''"));
    lines.push('```');
    lines.push('');
  }
  if (missing.size > 0) {
    lines.push('## Not resolved');
    lines.push('');
    lines.push(
      'These shipped dependencies could not be read from `node_modules` when this file was',
      'generated (run `pnpm install` first). They still ship, so this file is incomplete until',
      'they resolve:',
    );
    lines.push('');
    for (const name of [...missing].sort()) lines.push(`- ${name}`);
    lines.push('');
  }
  return `${lines.join('\n')}\n`;
}

if (!existsSync(join(repoRoot, 'node_modules'))) {
  console.error('[notices] node_modules not found — run `pnpm install` first.');
  process.exit(1);
}

const shipped = collectShipped();
const document = render(shipped, readBundledComponents(), readPythonPackages());

if (checkOnly) {
  const current = existsSync(outPath) ? readFileSync(outPath, 'utf8') : '';
  if (current !== document) {
    console.error(
      '[notices] THIRD-PARTY-NOTICES.md is out of date. Run `pnpm notices:generate` and commit it.',
    );
    process.exit(1);
  }
  console.log('[notices] THIRD-PARTY-NOTICES.md is up to date.');
} else {
  writeFileSync(outPath, document, 'utf8');
  console.log(
    `[notices] wrote ${outPath}: ${shipped.packages.size} npm packages, ` +
      `${readPythonPackages().length} Python packages.`,
  );
  if (shipped.missing.size > 0) {
    console.warn(`[notices] could not resolve: ${[...shipped.missing].join(', ')}`);
  }
}
