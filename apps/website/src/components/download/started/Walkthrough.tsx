'use client';

import { installSteps } from '@/lib/download-started';
import type { BuildId } from '@/lib/releases';
import { walkthroughKind, type Beat, type Prop } from '@/lib/walkthrough';
import { AppWindow } from './AppWindow';
import { BrowserWindow, DownloadsPopover } from './BrowserWindow';
import { DiskWindow, SettingsWindow, SetupWindow, SmartScreenDialog } from './InstallWindows';
import { TerminalWindow, type TerminalLine } from './TerminalWindow';
import { PointerGlyph } from './glyphs';
import { u } from './units';
import './walkthrough.css';

const POINTER_W = 19;
const LINES: readonly Prop[] = ['line1', 'line2', 'line3'];

function terminalLines(build: BuildId, fileName?: string): TerminalLine[] {
  const commands = installSteps(build, fileName).flatMap((step) => (step.command ? [{ text: step.command }] : []));
  return build === 'linux-deb' ? [...commands, { text: 'Setting up framepilot ... done', output: true }] : commands;
}

/**
 * The drawn desktop at one beat. It holds no state and no timer: a new beat changes attributes, and
 * CSS transitions carry each object from wherever it is, so a jump mid-move never snaps.
 */
export function Walkthrough({
  beat,
  build,
  fileName,
  size,
}: {
  beat: Beat;
  build: BuildId;
  fileName?: string;
  size: string | null;
}) {
  const kind = walkthroughKind(build);
  const shows = (prop: Prop) => beat.show.includes(prop);
  const [x, y] = beat.at ?? [0, 0];
  const pressed = beat.pressed === true;
  const terminal = kind === 'appimage' || kind === 'deb';

  return (
    <div aria-hidden className="wt" data-beat={beat.id}>
      <div className="wt-scene">
        <BrowserWindow kind={kind} veiled={beat.show.some((prop) => prop !== 'popover')} marked={beat.step === 0 && !shows('terminal')} />

        {!terminal && (
          <DownloadsPopover
            kind={kind}
            on={shows('popover')}
            pressed={pressed}
            fileName={fileName ?? (kind === 'mac' ? 'FramePilot.dmg' : 'FramePilot-Setup.exe')}
            size={size}
          />
        )}
        {kind === 'mac' && (
          <>
            <DiskWindow
              on={shows('disk')}
              icon={shows('carried') ? 'carried' : shows('dropped') ? 'dropped' : 'resting'}
              moved={shows('dropped')}
            />
            <SettingsWindow on={shows('settings')} pressed={pressed} />
          </>
        )}
        {kind === 'windows' && (
          <>
            <SmartScreenDialog on={shows('smartscreen')} details={shows('details')} pressed={pressed} />
            <SetupWindow on={shows('setup')} installing={shows('installing')} />
          </>
        )}
        {terminal && (
          <TerminalWindow on={shows('terminal')} lines={terminalLines(build, fileName)} shown={LINES.filter(shows).length} />
        )}
        <AppWindow on={shows('app')} mac={kind === 'mac'} />

        {!terminal && (
          <div className="wt-x" style={{ transform: `translateX(${u(x)})` }}>
            <div className="wt-y" style={{ transform: `translateY(${u(y)})` }}>
              <div className="wt-press" data-pressed={pressed} style={{ width: u(POINTER_W), marginLeft: u(-2), marginTop: u(-2), transformOrigin: '0 0' }}>
                <PointerGlyph inverted={kind === 'windows'} />
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
