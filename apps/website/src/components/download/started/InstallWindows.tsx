import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { CSSProperties, ReactNode } from 'react';
import { LogoMark } from '@/components/Logo';
import { DRAG } from '@/lib/walkthrough';
import { ApplicationsGlyph } from './glyphs';
import { box, u } from './units';

export function TrafficLights() {
  return (
    <span className="absolute inset-y-0 flex items-center" style={{ left: u(12), gap: u(7) }}>
      {['#ff5f57', '#febc2e', '#28c840'].map((color) => (
        <span key={color} className="rounded-full" style={{ width: u(11), height: u(11), background: color, boxShadow: 'inset 0 0 0 0.5px rgba(0,0,0,.18)' }} />
      ))}
    </span>
  );
}

function Frame({
  on,
  radius = 11,
  style,
  className = '',
  children,
}: {
  on: boolean;
  radius?: number;
  style: CSSProperties;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      data-on={on}
      data-from="below"
      className={`wt-window overflow-hidden bg-[var(--o-win)] ${className}`}
      style={{ ...style, borderRadius: u(radius), boxShadow: 'var(--o-shadow-front)' }}
    >
      {children}
    </div>
  );
}

function AppIcon({ size }: { size: number }) {
  return (
    <span className="block [&>img]:!size-full [&>img]:!rounded-[inherit]" style={{ width: u(size), height: u(size), borderRadius: u(size * 0.24), boxShadow: '0 0 0 0.75px rgba(255,255,255,.16), 0 2px 6px rgba(0,0,0,.24)' }}>
      <LogoMark size={64} />
    </span>
  );
}

type IconState = 'resting' | 'carried' | 'dropped';

/** The opened disk image: the app on the left, where it goes on the right. */
export function DiskWindow({ on, icon, moved }: { on: boolean; icon: IconState; moved: boolean }) {
  return (
    <Frame on={on} style={box(94, 214, 332, 202)}>
      <div className="relative grid place-items-center border-b border-[var(--o-line)] bg-[var(--o-bar)] font-semibold" style={{ height: u(32), fontSize: u(12.5) }}>
        <TrafficLights />
        FramePilot
      </div>

      <div className="text-center" style={box(182, 58, 120)}>
        <span className="mx-auto block" style={{ width: u(84), height: u(76) }}>
          <ApplicationsGlyph />
        </span>
        <span className="mt-[0.5em] block" style={{ fontSize: u(12) }}>
          Applications
        </span>
      </div>
      <span
        className="wt-fade"
        data-on={moved}
        style={{ ...box(188, 46, 108, 122), borderRadius: u(12), background: 'color-mix(in srgb, #3b8fe0 16%, transparent)', boxShadow: 'inset 0 0 0 1.5px rgba(59,143,224,.55)' }}
      />

      <span className="text-center" style={{ ...box(30, 142, 120), fontSize: u(12) }}>
        FramePilot
      </span>
      {/* The disk image keeps its copy: what the pointer carries is a second one. */}
      <div className="transition-opacity duration-200" style={{ ...box(52, 60, 76), opacity: icon === 'carried' ? 0.45 : 1 }}>
        <AppIcon size={76} />
      </div>
      <div className="wt-carry" data-home={!on} style={box(52, 60, 76, 76)}>
        <div className="wt-x" style={{ transform: `translateX(${u(moved ? DRAG.x : 0)})` }}>
          <div className="wt-y" style={{ position: 'relative', transform: `translateY(${u(moved ? DRAG.y : 0)})` }}>
            <div className="wt-icon" data-state={icon}>
              <AppIcon size={76} />
            </div>
          </div>
        </div>
      </div>
    </Frame>
  );
}

function OsKey({ children, pressed, style }: { children: ReactNode; pressed: boolean; style?: CSSProperties }) {
  return (
    <span
      data-pressed={pressed}
      className="wt-key inline-block shrink-0 whitespace-nowrap bg-[var(--o-key)] font-medium"
      style={{
        padding: `${u(5)} ${u(11)}`,
        borderRadius: u(6),
        fontSize: u(12),
        boxShadow: '0 0 0 1px var(--o-key-line), 0 1px 2px rgba(0,0,0,.08)',
        ...style,
      }}
    >
      {children}
    </span>
  );
}

const SETTINGS_ROWS = [62, 48, 70, 54, 44];

/** System Settings, open at the row that lets the app through. */
export function SettingsWindow({ on, pressed }: { on: boolean; pressed: boolean }) {
  return (
    <Frame on={on} style={box(26, 196, 400, 204)}>
      <div className="absolute inset-y-0 left-0 bg-[var(--o-soft)]" style={{ width: u(104) }}>
        <span className="relative block" style={{ height: u(36) }}>
          <TrafficLights />
        </span>
        <div className="flex flex-col" style={{ gap: u(4), padding: `${u(6)} ${u(9)}` }}>
          {SETTINGS_ROWS.map((width, index) => (
            <span
              key={width}
              className="flex items-center"
              style={{ gap: u(7), height: u(24), padding: `0 ${u(6)}`, borderRadius: u(6), background: index === 2 ? 'var(--o-fill)' : undefined }}
            >
              <span className="shrink-0" style={{ width: u(13), height: u(13), borderRadius: u(4), background: index === 2 ? '#3b8fe0' : 'var(--o-icon)', opacity: index === 2 ? 1 : 0.35 }} />
              <span className="rounded-full bg-[var(--o-icon)]" style={{ width: `${width}%`, height: u(5), opacity: index === 2 ? 0.65 : 0.3 }} />
            </span>
          ))}
        </div>
      </div>
      <div style={box(104, 0, 296)}>
        <div className="flex items-center font-semibold" style={{ height: u(44), padding: `0 ${u(16)}`, gap: u(8), fontSize: u(14) }}>
          <span className="flex text-[var(--o-icon)] [&_svg]:size-full" aria-hidden>
            <span style={{ width: u(14) }}>
              <ChevronLeft strokeWidth={2} />
            </span>
            <span className="opacity-45" style={{ width: u(14) }}>
              <ChevronRight strokeWidth={2} />
            </span>
          </span>
          Privacy &amp; Security
        </div>
        <div style={{ padding: `${u(8)} ${u(16)}` }}>
          <p className="font-semibold" style={{ fontSize: u(12.5) }}>
            Security
          </p>
          <div className="bg-[var(--o-soft)]" style={{ marginTop: u(8), padding: u(12), borderRadius: u(9) }}>
            <p style={{ fontSize: u(12.5), lineHeight: 1.4 }}>&ldquo;FramePilot&rdquo; was blocked to protect your Mac.</p>
            <div className="flex justify-end" style={{ marginTop: u(12) }}>
              <OsKey pressed={pressed}>Open Anyway</OsKey>
            </div>
          </div>
        </div>
      </div>
    </Frame>
  );
}

/** SmartScreen, before and after "More info". Its blue is the thing people recognise. */
export function SmartScreenDialog({ on, details, pressed }: { on: boolean; details: boolean; pressed: boolean }) {
  return (
    <div
      data-on={on}
      data-from="below"
      className="wt-window text-white"
      style={{ ...box(84, 196, 336, 226), padding: u(22), background: '#0c5fae', boxShadow: 'var(--o-shadow-front)', borderRadius: u(4) }}
    >
      <p style={{ fontSize: u(20), lineHeight: 1.2 }}>Windows protected your PC</p>
      <p style={{ marginTop: u(12), fontSize: u(12), lineHeight: 1.45 }}>
        Microsoft Defender SmartScreen prevented an unrecognized app from starting.
      </p>
      <span className="wt-fade underline underline-offset-2" data-on={!details} style={{ ...box(22, 106, 80), fontSize: u(12) }}>
        More info
      </span>
      <span className="wt-fade" data-on={details} style={{ ...box(22, 106, 290), fontSize: u(12), lineHeight: 1.6 }}>
        App: FramePilot Setup
        <br />
        Publisher: Unknown publisher
      </span>
      <span className="absolute flex" style={{ right: u(22), bottom: u(20), gap: u(10), fontSize: u(12) }}>
        <span
          className="wt-fade"
          data-on={details}
          style={{ padding: `${u(6)} ${u(14)}`, background: 'rgba(255,255,255,.2)', boxShadow: 'inset 0 0 0 1.5px #fff' }}
        >
          <span className="wt-key block" data-pressed={pressed && details}>
            Run anyway
          </span>
        </span>
        <span style={{ padding: `${u(6)} ${u(14)}`, background: 'rgba(255,255,255,.2)', boxShadow: 'inset 0 0 0 1px rgba(255,255,255,.35)' }}>
          Don&rsquo;t run
        </span>
      </span>
    </div>
  );
}

/** The installer at work. The bar belongs to the drawn setup, not to the visitor's download. */
export function SetupWindow({ on, installing }: { on: boolean; installing: boolean }) {
  return (
    <Frame on={on} radius={8} style={box(84, 214, 330, 200)}>
      <div className="flex items-center" style={{ height: u(34), padding: `0 ${u(12)}`, gap: u(8), fontSize: u(12) }}>
        <AppIcon size={16} />
        FramePilot Setup
      </div>
      <div style={{ padding: `${u(14)} ${u(20)}` }}>
        <p className="font-semibold" style={{ fontSize: u(15) }}>
          Installing
        </p>
        <p className="text-[var(--o-t2)]" style={{ marginTop: u(3), fontSize: u(12) }}>
          Please wait while FramePilot is being installed.
        </p>
        <span className="block overflow-hidden rounded-full bg-[var(--o-fill)]" style={{ marginTop: u(20), height: u(7) }}>
          <span className="wt-bar block size-full rounded-full bg-[#2f8f4e]" data-on={installing} />
        </span>
      </div>
      <span className="absolute flex" style={{ right: u(16), bottom: u(15), gap: u(8) }}>
        <OsKey pressed={false} style={{ opacity: 0.5 }}>
          Next
        </OsKey>
        <OsKey pressed={false}>Cancel</OsKey>
      </span>
    </Frame>
  );
}
