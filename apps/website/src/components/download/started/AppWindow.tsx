import { LogoMark } from '@/components/Logo';
import { TrafficLights } from './InstallWindows';
import { box, u } from './units';

type Clip = [left: number, width: number];

const VIDEO: Clip[] = [
  [0, 86],
  [89, 58],
  [150, 112],
  [265, 88],
];
const CAPTIONS: Clip[] = [
  [6, 46],
  [58, 34],
  [104, 52],
  [170, 40],
  [222, 62],
  [292, 38],
];
/** Heights of the drawn voice track. Whole units: engines differ in the last digits of a sine. */
const WAVE = Array.from({ length: 88 }, (_, index) => {
  const phrase = Math.abs(Math.sin(index * 0.29)) * 0.7 + Math.abs(Math.sin(index * 1.7)) * 0.3;
  return Math.max(2, Math.round(phrase * 18));
});

const TIMELINE_LEFT = 16;

/** FramePilot itself, open on a first edit: the reason for the three steps. */
export function AppWindow({ on, mac }: { on: boolean; mac: boolean }) {
  return (
    <div
      data-on={on}
      data-from="below"
      className="wt-window fp-app overflow-hidden bg-[var(--a-canvas)]"
      style={{ ...box(22, 138, 404, 312), borderRadius: u(11), boxShadow: 'var(--o-shadow-front)' }}
    >
      <div className="relative flex items-center justify-center bg-[var(--a-top)] font-medium" style={{ height: u(32), gap: u(7), fontSize: u(12) }}>
        {mac && <TrafficLights />}
        <span className="block [&>img]:!size-full [&>img]:!rounded-[inherit]" style={{ width: u(16), height: u(16), borderRadius: u(4) }}>
          <LogoMark />
        </span>
        FramePilot
      </div>
      <div className="relative grid place-items-center bg-[var(--a-work)]" style={{ height: u(166) }}>
        <img src="/hero/interview.jpg" alt="" className="object-cover" style={{ width: u(258), height: u(145), borderRadius: u(5) }} />
      </div>
      <div className="relative border-t border-[var(--a-line)] bg-[var(--a-dock)]" style={{ height: u(114) }}>
        <div style={{ ...box(TIMELINE_LEFT, 14, 372, 34) }}>
          {VIDEO.map(([left, width]) => (
            <span
              key={left}
              className="overflow-hidden bg-[var(--a-video)]"
              style={{ ...box(left, 0, width, 34), padding: `${u(7)} 0 0`, borderRadius: u(4), border: '1px solid var(--a-video-edge)' }}
            >
              <span className="block size-full" style={{ backgroundImage: 'url(/hero/interview-strip.jpg)', backgroundSize: 'auto 100%', backgroundPosition: `${-left}px 0` }} />
            </span>
          ))}
        </div>
        <div
          className="flex items-center overflow-hidden bg-[var(--a-audio)]"
          style={{ ...box(TIMELINE_LEFT, 52, 353, 26), borderRadius: u(4), gap: u(1.6), padding: `0 ${u(4)}`, boxShadow: 'inset 0 0 0 1px var(--a-audio-edge)' }}
        >
          {WAVE.map((level, index) => (
            <span key={index} className="shrink-0 rounded-full bg-[var(--a-wave)]" style={{ width: u(2.3), height: u(level) }} />
          ))}
        </div>
        {CAPTIONS.map(([left, width]) => (
          <span
            key={left}
            className="bg-[var(--a-caption)]"
            style={{ ...box(TIMELINE_LEFT + left, 82, width, 16), borderRadius: u(4), boxShadow: 'inset 0 0 0 1px var(--a-caption-edge)' }}
          />
        ))}
        <span className="bg-[var(--a-playhead)]" style={box(TIMELINE_LEFT + 148, 6, 1.5, 98)} />
        <span className="rounded-full bg-[var(--a-playhead)]" style={box(TIMELINE_LEFT + 144.5, 3, 8.5, 8.5)} />
      </div>
    </div>
  );
}
