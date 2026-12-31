import type { CSSProperties } from 'react';
import { box, u } from './units';

const KEY_MS = 32;

export interface TerminalLine {
  text: string;
  /** Printed by the command above it, all at once, rather than typed. */
  output?: boolean;
}

/** A terminal where each line types itself when its turn comes. */
export function TerminalWindow({ on, lines, shown }: { on: boolean; lines: readonly TerminalLine[]; shown: number }) {
  return (
    <div
      data-on={on}
      data-from="below"
      className="wt-window overflow-hidden bg-[#1b1a18] text-[#ece7dc]"
      style={{ ...box(30, 210, 392, 164), borderRadius: u(10), boxShadow: 'var(--o-shadow-front)' }}
    >
      <div className="grid place-items-center bg-[#2a2926] text-[#b5afa1]" style={{ height: u(32), fontSize: u(12) }}>
        Terminal
      </div>
      <div className="font-mono" style={{ padding: `${u(16)} ${u(16)}`, fontSize: u(11.8), lineHeight: 2 }}>
        {lines.map((line, index) => {
          const typed = index < shown;
          const waiting = index === Math.max(0, shown - 1);
          return (
            <p
              key={line.text}
              className="wt-line relative whitespace-pre"
              data-on={typed}
              style={{ '--n': line.text.length, '--key-ms': line.output ? '0ms' : `${KEY_MS}ms` } as CSSProperties}
            >
              {!line.output && (
                <span className="wt-fade text-[#e88a45]" data-on={typed || (index === 0 && shown === 0)}>
                  ${' '}
                </span>
              )}
              {Array.from(line.text, (char, position) => (
                <span key={position} className="wt-char" style={{ '--i': position, color: line.output ? '#a9a294' : undefined } as CSSProperties}>
                  {char}
                </span>
              ))}
              {/* On every typed line, so it is already waiting at the prompt when its line begins. */}
              {!line.output && (
                <span
                  className="wt-caret absolute top-1/2 -mt-[0.6em] h-[1.2em] w-[1ch] bg-[#ece7dc]"
                  style={{ left: '2ch', opacity: waiting ? 1 : 0 }}
                />
              )}
            </p>
          );
        })}
      </div>
    </div>
  );
}
