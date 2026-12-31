import type { CSSProperties } from 'react';

/** A length in the walkthrough's own design units (see `--u` in walkthrough.css). */
export function u(units: number): string {
  return `calc(var(--u) * ${units})`;
}

/** An absolutely placed box in design units. */
export function box(left: number, top: number, width: number, height?: number): CSSProperties {
  return { position: 'absolute', left: u(left), top: u(top), width: u(width), ...(height ? { height: u(height) } : {}) };
}
