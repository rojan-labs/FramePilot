import { app } from 'electron';
import { createLogger } from '@framepilot/shared-types';
import { registerDeferredDesktopServices } from './ipc/deferred-services.js';
import { installScopedConsoleRouter } from './scoped-console.js';
import { claimSingleInstance } from './single-instance.js';

// Route the legacy composition root's remaining bare console calls through the shared
// logger. New desktop modules use createLogger directly.
installScopedConsoleRouter(console, createLogger('desktop:console'));

// Before main.js loads: its startup sweeps up child processes and writes to userData, neither of
// which a second instance may do to the first.
if (claimSingleInstance(app)) {
  // Register lightweight channel stubs before the lifecycle module creates the window.
  // The filesystem/schema-heavy implementations load only when those features are used.
  registerDeferredDesktopServices();

  await import('./main.js');
}
