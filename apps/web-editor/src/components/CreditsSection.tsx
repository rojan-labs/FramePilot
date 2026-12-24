/**
 * Credits — every asset in this project that carries a credit, and the actions
 * that put them on the clipboard.
 *
 * ## Why this is part of export and not a settings page
 *
 * `Asset.source` (schema v20) records a licence obligation at the moment a track
 * is fetched. The obligation itself lands weeks later, when the user publishes.
 * A badge in a search panel they closed cannot discharge it — so the project
 * remembers, and this is where it says so, next to the button that produces the
 * file they are about to upload (ADR 0138,
 * `plan/3rd-party-sourcing/PHASE-1-provenance-schema.md`).
 *
 * ## Two groups, because there are two different obligations
 *
 * **Required** is a licence term: a CC-BY track is not licensed unless the
 * credit appears. **Suggested** is a courtesy: Pexels' content licence obliges
 * the end user to credit nobody, while its API guidelines ask the *app* to link
 * to Pexels and to name photographers "when possible" — two obligations landing
 * on two different parties.
 *
 * Collapsing them either way is wrong. Marking Pexels items "required" would
 * tell users their video needs a credit line it does not, which teaches them to
 * ignore the badge on the CC-BY track where it is real. Dropping the credit
 * entirely would throw away the photographer's name the provider took care to
 * send (`plan/3rd-party-sourcing/photo-video/README.md` §D4).
 *
 * The empty state is a positive confirmation, not a blank panel: "nothing needs
 * crediting" is the answer to a real question, and leaving it unanswered would
 * make the user go and check by hand.
 *
 * Credits are **not** burned into the rendered video. That is a compositing
 * decision with layout, duration and style implications, and most creators
 * credit in a description instead. Its absence is a decision, not an omission.
 */
import { type JSX, useCallback, useEffect, useMemo, useState } from 'react';
import type { Asset } from '@framepilot/timeline-schema';
import { Button } from '@framepilot/ui';
import { assetDisplayName } from '../editor/selectors.js';

export interface CreditsSectionProps {
  /** The project's media bin. Assets with no `source` are ignored entirely. */
  readonly assets: readonly Asset[];
}

/** An asset that carries a credit, reduced to what the list renders. */
interface CreditRow {
  readonly assetId: string;
  /** The ready-to-paste line the provider supplied, or one assembled from what it did. */
  readonly line: string;
  readonly license: string;
  readonly licenseUrl?: string | undefined;
  /** How many assets share this exact line (a library's stickers all do). */
  readonly count: number;
}

/**
 * The credit line for one asset.
 *
 * The provider's own `attribution` string is preferred verbatim — Openverse
 * composes a correct one per licence, and rewriting it risks producing a credit
 * that does not satisfy the terms. The fallback assembles the same three facts
 * for a provider that supplies none, and degrades a field at a time rather than
 * dropping the whole line: an incomplete credit the user can finish beats no
 * credit at all.
 */
function creditLine(asset: Asset): string {
  const source = asset.source;
  if (!source) return '';
  if (source.attribution) return source.attribution;
  const who = source.creator ?? 'Unknown creator';
  return `"${assetDisplayName(asset, asset.id)}" by ${who} (${source.license})`;
}

function toRow(asset: Asset): CreditRow {
  return {
    assetId: asset.id,
    line: creditLine(asset),
    license: asset.source?.license ?? '',
    licenseUrl: asset.source?.licenseUrl ?? undefined,
    count: 1,
  };
}

/**
 * Identical lines as one row with a count, in first-appearance order (plan/elements G10): ten
 * stickers from one library owe one line, and a pasted description with that line ten times
 * would be noise.
 */
function grouped(rows: readonly CreditRow[]): CreditRow[] {
  const byLine = new Map<string, CreditRow>();
  for (const row of rows) {
    const key = `${row.line}\u0000${row.license}`;
    const seen = byLine.get(key);
    byLine.set(key, seen === undefined ? row : { ...seen, count: seen.count + 1 });
  }
  return [...byLine.values()];
}

/** Rows for every asset whose **licence** obliges a credit, in bin order. */
export function creditRows(assets: readonly Asset[]): CreditRow[] {
  return grouped(assets.filter((asset) => asset.source?.attributionRequired === true).map(toRow));
}

/**
 * Rows for assets that carry a credit without requiring one.
 *
 * An asset only appears here if the provider actually supplied a name — a
 * "suggested credit" with nobody in it is not a suggestion, it is a blank line
 * the user would paste into their description.
 */
export function suggestedCreditRows(assets: readonly Asset[]): CreditRow[] {
  const rows = assets
    .filter(
      (asset) =>
        asset.source !== undefined &&
        asset.source !== null &&
        asset.source.attributionRequired !== true &&
        (Boolean(asset.source.attribution) || Boolean(asset.source.creator)),
    )
    .map(toRow);
  return grouped(rows);
}

/** Every required credit as one plain-text block, ready to paste. */
export function creditsText(assets: readonly Asset[]): string {
  return creditRows(assets)
    .map((row) => row.line)
    .join('\n');
}

/** Every suggested credit as one plain-text block. */
export function suggestedCreditsText(assets: readonly Asset[]): string {
  return suggestedCreditRows(assets)
    .map((row) => row.line)
    .join('\n');
}

export function CreditsSection({ assets }: CreditsSectionProps): JSX.Element {
  const required = useMemo(() => creditRows(assets), [assets]);
  const suggested = useMemo(() => suggestedCreditRows(assets), [assets]);

  if (required.length === 0 && suggested.length === 0) {
    return (
      <section
        className="export-credits export-credits--empty"
        aria-labelledby="export-credits-heading"
      >
        <h3 id="export-credits-heading">Credits</h3>
        <p className="export-credits-empty">Nothing in this project requires credit.</p>
      </section>
    );
  }

  // Open when a licence actually obliges a credit, collapsed when the list is
  // only courtesy suggestions. Credits are the longest thing in the export
  // popover and the only part that grows without bound with the project, so a
  // twenty-track montage used to bury every control under it — but a *required*
  // credit is a licence term, and hiding that behind a click would be the wrong
  // default in the one place the obligation is meant to be unmissable.
  return (
    <details
      className="export-credits export-disclosure"
      open={required.length > 0}
      aria-labelledby="export-credits-heading"
    >
      <summary>
        <span id="export-credits-heading" className="export-section-head">
          Credits
        </span>
        <span className="export-disclosure-meta">
          {required.length > 0 ? `${required.length} required` : `${suggested.length} suggested`}
        </span>
      </summary>
      <div className="export-disclosure-body">
        {required.length > 0 ? (
          <CreditGroup
            rows={required}
            text={creditsText(assets)}
            note={
              required.length === 1
                ? '1 track in this project requires credit. Paste this into your video description.'
                : `${required.length} tracks in this project require credit. Paste these into your video description.`
            }
            copyLabel="Copy all credits"
            copyAriaLabel="Copy required credits"
          />
        ) : (
          // Said out loud rather than left as an absence: with only Pexels media in
          // the project, "do I owe anyone a credit?" still has an answer.
          <p className="export-credits-empty">Nothing in this project requires credit.</p>
        )}

        {suggested.length > 0 ? (
          <CreditGroup
            rows={suggested}
            text={suggestedCreditsText(assets)}
            heading="Suggested credits"
            note="Not required by the licence, but appreciated by the creators."
            copyLabel="Copy suggested credits"
            copyAriaLabel="Copy suggested credits"
          />
        ) : null}
      </div>
    </details>
  );
}

function CreditGroup({
  rows,
  text,
  heading,
  note,
  copyLabel,
  copyAriaLabel,
}: {
  readonly rows: readonly CreditRow[];
  readonly text: string;
  readonly heading?: string;
  readonly note: string;
  readonly copyLabel: string;
  readonly copyAriaLabel: string;
}): JSX.Element {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1400);
    return () => clearTimeout(timer);
  }, [copied]);

  const [copyFailed, setCopyFailed] = useState(false);
  const onCopy = useCallback(() => {
    // A clipboard write rejects on a denied permission or a non-secure context,
    // and an unhandled rejection here would leave the button looking like it did
    // nothing. Say so instead: the credits are selectable text either way.
    navigator.clipboard
      ?.writeText(text)
      .then(() => {
        setCopyFailed(false);
        setCopied(true);
      })
      .catch(() => setCopyFailed(true));
  }, [text]);

  return (
    <div className="export-credits-group">
      {heading ? <h4 className="export-credits-subhead">{heading}</h4> : null}
      <p className="export-credits-note">{note}</p>
      <ul className="export-credits-list">
        {rows.map((row) => (
          <li key={row.assetId} className="export-credits-item">
            <span className="export-credits-line">{row.line}</span>
            {row.count > 1 ? (
              <span className="export-credits-count">{`×${String(row.count)}`}</span>
            ) : null}
            {row.licenseUrl ? (
              <a
                className="export-credits-license"
                href={row.licenseUrl}
                target="_blank"
                rel="noreferrer noopener"
              >
                {row.license}
              </a>
            ) : (
              <span className="export-credits-license">{row.license}</span>
            )}
          </li>
        ))}
      </ul>
      {/* Two copy buttons can coexist here, so each gets a distinct accessible
          name — "Copy all credits" twice would be ambiguous by name alone. */}
      <Button variant="ghost" type="button" aria-label={copyAriaLabel} onClick={onCopy}>
        {copied ? 'Copied' : copyLabel}
      </Button>
      {copyFailed ? (
        <span className="export-credits-note" role="status">
          Copying is blocked here. Select the credits above and copy them yourself.
        </span>
      ) : null}
      {/* The label flip is invisible to a screen reader; announce the result
          separately, outside the button so it never joins its accessible name. */}
      <span className="sr-only" aria-live="polite">
        {copied ? 'Credits copied' : ''}
      </span>
    </div>
  );
}
