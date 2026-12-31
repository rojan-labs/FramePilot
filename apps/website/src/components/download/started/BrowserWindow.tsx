import { CircleArrowDown, Copy, Ellipsis, Minus, Plus, RotateCw, Share, Square, X } from 'lucide-react';
import type { ReactNode } from 'react';
import { LogoMark } from '@/components/Logo';
import { Arrow, Circle, Note } from '@/components/hand/Marks';
import type { WalkthroughKind } from '@/lib/walkthrough';
import { FileName } from './FileName';
import { DiskGlyph } from './glyphs';
import { box, u } from './units';

/*
 * The visitor's browser. Its right edge is the one with the downloads button, so the window hangs
 * in from the left and runs off the stage there and at the foot.
 */
const RIGHT_EDGE = 404;
const TOP = 64;
const WIDTH = 1200;
const HEIGHT = 1000;
const TABS_H = 27;
const TOOLBAR_H = 46;
const DOWNLOADS_X = 278;

/** How far down the toolbar sits: Windows browsers carry a tab strip with the caption buttons. */
export function toolbarTop(kind: WalkthroughKind): number {
  return kind === 'windows' ? TOP + TABS_H : TOP;
}

function ToolbarIcon({ x, children, active = false }: { x: number; children: ReactNode; active?: boolean }) {
  return (
    <span
      className="absolute top-1/2 grid -translate-1/2 place-items-center [&_svg]:size-full"
      style={{ left: u(x - (RIGHT_EDGE - WIDTH)), width: u(17), height: u(17), color: active ? 'var(--o-t1)' : 'var(--o-icon)' }}
    >
      {children}
    </span>
  );
}

function CaptionButtons() {
  return (
    <span className="absolute inset-y-0 flex items-center text-[var(--o-icon)] [&_svg]:size-full" style={{ right: u(14), gap: u(20) }}>
      {[Minus, Square, X].map((Glyph, index) => (
        <span key={index} style={{ width: u(index === 1 ? 9 : 12) }}>
          <Glyph strokeWidth={1.75} />
        </span>
      ))}
    </span>
  );
}

/** The page behind: quiet shapes, because nothing on it matters here. */
function PageFiller({ top }: { top: number }) {
  const rows: [y: number, right: number, height: number][] = [
    [74, 118, 24],
    [108, 162, 24],
    [160, 74, 9],
    [177, 96, 9],
    [226, 40, 34],
    [330, 210, 9],
    [347, 176, 9],
    [364, 200, 9],
  ];
  return (
    <>
      {rows.map(([y, right, height]) => (
        <span
          key={y}
          className="bg-[var(--o-soft)]"
          style={{ ...box(0, top - TOP + y, right - (RIGHT_EDGE - WIDTH), height), borderRadius: u(5) }}
        />
      ))}
    </>
  );
}

export function BrowserWindow({ kind, veiled, marked }: { kind: WalkthroughKind; veiled: boolean; marked: boolean }) {
  const barTop = toolbarTop(kind);
  const windows = kind === 'windows';
  return (
    <>
      <div
        className="overflow-hidden bg-[var(--o-win)]"
        style={{ ...box(RIGHT_EDGE - WIDTH, TOP, WIDTH, HEIGHT), borderRadius: u(windows ? 8 : 12), boxShadow: 'var(--o-shadow)' }}
      >
        {windows && (
          <div className="relative bg-[var(--o-fill)]" style={{ height: u(TABS_H) }}>
            <CaptionButtons />
          </div>
        )}
        <div className="relative border-b border-[var(--o-line)] bg-[var(--o-bar)]" style={{ height: u(TOOLBAR_H) }}>
          <span
            className="absolute inset-y-0 my-auto left-0 bg-[var(--o-fill)]"
            style={{ width: u(228 - (RIGHT_EDGE - WIDTH)), height: u(27), borderRadius: u(windows ? 14 : 8) }}
          />
          <ToolbarIcon x={212}>
            <RotateCw strokeWidth={1.75} className="scale-[0.82]" />
          </ToolbarIcon>
          <ToolbarIcon x={DOWNLOADS_X} active>
            <CircleArrowDown strokeWidth={2} />
          </ToolbarIcon>
          <ToolbarIcon x={315}>{windows ? <Copy strokeWidth={1.75} /> : <Share strokeWidth={1.75} />}</ToolbarIcon>
          <ToolbarIcon x={348}>
            <Plus strokeWidth={1.75} />
          </ToolbarIcon>
          <ToolbarIcon x={381}>{windows ? <Ellipsis strokeWidth={1.75} /> : <Copy strokeWidth={1.75} />}</ToolbarIcon>
        </div>
        <PageFiller top={barTop} />
        <span className="wt-fade absolute inset-0 bg-[var(--o-veil)]" data-on={veiled} />
      </div>

      {/* The one thing to find, marked the way this site marks things: in grease pencil. */}
      <div className="wt-fade absolute inset-0" data-on={marked}>
        <Circle eager delay={0.5} weight={3.4} className="absolute" style={box(DOWNLOADS_X - 24, barTop + 3, 48, 40)} />
        <span className="absolute" style={{ right: u(440 - 238), top: u(18), fontSize: u(23) }}>
          <Note rotate={-3}>your file is here</Note>
        </span>
        <Arrow
          eager
          delay={1.1}
          weight={4.4}
          className="absolute"
          style={windows ? box(243, 30, 34, 58) : box(243, 31, 30, 30)}
        />
      </div>
    </>
  );
}

/** What the downloads button opens: the installer, named and sized as it really is. */
export function DownloadsPopover({
  kind,
  on,
  pressed,
  fileName,
  size,
}: {
  kind: WalkthroughKind;
  on: boolean;
  pressed: boolean;
  fileName: string;
  size: string | null;
}) {
  const windows = kind === 'windows';
  return (
    <div
      data-on={on}
      className="wt-pop bg-[var(--o-win)]"
      style={{
        ...box(130, toolbarTop(kind) + TOOLBAR_H + 5, 262),
        padding: u(6),
        borderRadius: u(windows ? 8 : 12),
        boxShadow: 'var(--o-shadow-front)',
        transformOrigin: `${u(DOWNLOADS_X - 130)} 0`,
      }}
    >
      {windows && (
        <p className="font-semibold" style={{ padding: `${u(6)} ${u(8)} ${u(7)}`, fontSize: u(13) }}>
          Downloads
        </p>
      )}
      <div className="flex items-center" style={{ gap: u(10), padding: `${u(7)} ${u(8)}`, borderRadius: u(7), background: 'var(--o-soft)' }}>
        <span className="wt-key block shrink-0" data-pressed={pressed} style={{ width: u(34), height: u(34) }}>
          {windows ? (
            <span className="grid size-full [&>img]:!size-full [&>img]:!rounded-[inherit]" style={{ borderRadius: u(8) }}>
              <LogoMark />
            </span>
          ) : (
            <DiskGlyph />
          )}
        </span>
        <span className="min-w-0 flex-1">
          <FileName name={fileName} className="font-medium" />
          <span className="block text-[var(--o-t2)]" style={{ fontSize: u(11) }}>
            {[size, windows ? 'Open file' : null].filter(Boolean).join(', ') || 'Saved'}
          </span>
        </span>
      </div>
    </div>
  );
}
