import { MAC_PERMISSION_KINDS, type MacPermissionKind, type MacPermissionNeed, type MacPermissionStatus, type MacPermissionStatuses } from '@yuri/shared-types';
import { isChromeDevToolsPortError } from './permission-errors';

const THROTTLE_MS = 600_000;

/** Shares open cards across windows and throttles each kind so a retry loop can't nag. */
export class MacPermissionNotices {
  private statuses: Partial<MacPermissionStatuses> = {};
  private readonly open = new Set<MacPermissionKind>();
  private readonly raisedAt = new Map<MacPermissionKind, number>();

  constructor(private readonly send: (msg: Record<string, unknown>) => void, private readonly now: () => number = Date.now) {}

  setStatuses(s: Partial<MacPermissionStatuses>): void {
    Object.assign(this.statuses, s);
    for (const kind of MAC_PERMISSION_KINDS) {
      if (s[kind] === 'granted' && this.open.delete(kind)) this.send({ type: 'mac_permission_resolved', kind });
    }
  }

  status(kind: MacPermissionKind): MacPermissionStatus {
    return this.statuses[kind] ?? 'unknown';
  }

  raise(need: MacPermissionNeed): boolean {
    const last = this.raisedAt.get(need.kind);
    // The throttle alone decides. "Still open" once blocked every later card of that kind until it was granted,
    // so a card nobody saw (raised with no window open, or lost in a reload) silenced that kind for good.
    // Past the throttle a new failure sends the card again; windows replace the one they hold by kind.
    if (last !== undefined && this.now() - last < THROTTLE_MS) return false;
    this.raisedAt.set(need.kind, this.now());
    this.open.add(need.kind);
    this.send({ type: 'mac_permission_needed', ...need });
    return true;
  }

  dismiss(kind: MacPermissionKind): void {
    // One dismissal resolves the shared card in every window.
    if (this.open.delete(kind)) this.send({ type: 'mac_permission_resolved', kind });
  }
}

export function chromeFailureText(text: string, notices: MacPermissionNotices): string | undefined {
  if (!isChromeDevToolsPortError(text) || notices.status('full_disk') !== 'missing') return undefined;
  notices.raise({ kind: 'full_disk', reason: "To control your Chrome tab I need to read Chrome's debugging file. Turn on Yuri in Full Disk Access, then I'll try again.", feature: 'chrome-devtools' });
  return text + " Full Disk Access is off for Yuri; I've put a button on screen to fix it.";
}
