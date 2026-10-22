import * as fs from 'fs';
import { bridgePathOf, hooksPath, install, planInstall, remove, status } from './approval-hook';

/** The Settings → Antigravity "ask me before it runs commands" row's WS messages (pure + disk, no server state). */
export type AgyHookAction = 'get' | 'install' | 'remove';

export function parseAgyHookMessage(type: unknown): AgyHookAction | null {
  switch (type) {
    case 'agy_hook_get': return 'get';
    case 'agy_hook_install': return 'install';
    case 'agy_hook_remove': return 'remove';
    default: return null;
  }
}

function readCurrent(home: string): unknown {
  try { return JSON.parse(fs.readFileSync(hooksPath(home), 'utf8')); } catch { return null; }
}

export function agyHookStatusMessage(home: string): Record<string, unknown> {
  const current = readCurrent(home);
  return { type: 'agy_hook_status', status: status(current, bridgePathOf(home)), plan: planInstall(current) };
}

/**
 * Run an action against `home`'s hooks file. Install/remove may throw (a hooks.json that is not an
 * object is refused): the error is returned for the caller to log, and the message still carries
 * the CURRENT status so the UI never sticks on a stale one.
 */
export function runAgyHookAction(action: AgyHookAction, home: string): { message: Record<string, unknown>; error?: string } {
  let error: string | undefined;
  try {
    if (action === 'install') install(home);
    else if (action === 'remove') remove(home);
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
  }
  return { message: agyHookStatusMessage(home), error };
}
