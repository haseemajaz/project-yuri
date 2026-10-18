// apps/daemon/src/approvals.ts
//
// On-screen approval for Yuri's OWN risky actions — the same toasts opencode's
// approvals use (permission_request → Allow once / Always / Deny → permission_reply).
// Before this, a "sensitive" tool only logged a console line and relied on her
// remembering to ask out loud.
//
// What needs approval (approvalNeeded) is deliberately narrow, so the toast means
// something when it appears:
//   - write_file outside the user's project folders (and outside ~/.yuri);
//   - shell commands that destroy work or publish it (force-push, reset --hard,
//     clean -f, publish, …). The truly catastrophic ones (rm -rf, sudo, …) are
//     still refused outright by tools/shell.ts and never reach this point.

import * as os from 'os';
import * as path from 'path';
import type { PermissionReply, PermissionRequest } from './brain/permissions';

export interface ApprovalNeed {
  /** Groups "Always": approving one force-push does not approve a file write. */
  kind: 'write_outside_projects' | 'destructive_shell' | 'connector_write';
  action: string;
  target: string;
  /** What "Always" will allow, when that is not just `target` (shown on the button). */
  always?: string;
}

/**
 * The toast for a connector write. Its "Always" is not per-target: the hub then makes the
 * tool free for EVERY consumer, permanently (until changed in Integrations), so the label
 * says exactly that. Pure.
 */
export function connectorApprovalNeed(a: { connector: string; tool: string; summary: string }): ApprovalNeed {
  return {
    kind: 'connector_write',
    action: `wants to use ${a.summary}`,
    target: a.summary,
    always: `every ${a.connector} ${a.tool} call, by any agent`,
  };
}

/** Shell commands that lose work or publish it — each needs a yes on screen. */
const DESTRUCTIVE_SHELL: Array<[RegExp, string]> = [
  [/\bgit\s+push\b/i, 'wants to push to a remote'],
  [/\bgit\s+reset\b[^|;&]*--hard\b/i, 'wants to discard uncommitted changes (git reset --hard)'],
  [/\bgit\s+clean\b[^|;&]*\s-[a-z]*f/i, 'wants to delete untracked files (git clean)'],
  [/\bgit\s+(checkout|restore)\s+(--\s+)?\.(\s|$)/i, 'wants to discard local changes'],
  [/\bgit\s+branch\b[^|;&]*\s-D\b/, 'wants to force-delete a branch'],
  [/\bgit\s+stash\s+(drop|clear)\b/i, 'wants to delete stashed work'],
  [/\bfind\b[^|;&]*\s-delete\b/i, 'wants to delete files (find -delete)'],
  [/\b(npm|pnpm|yarn)\s+publish\b/i, 'wants to publish a package'],
];

function inside(p: string, dir: string): boolean {
  const rel = path.relative(path.resolve(dir), path.resolve(p));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** Whether this tool call needs the user's on-screen yes, and how to ask. Pure. */
export function approvalNeeded(
  toolName: string,
  args: Record<string, unknown>,
  ctx: { projectDirs: string[]; home?: string },
): ApprovalNeed | null {
  if (toolName === 'write_file') {
    const target = typeof args.path === 'string' ? args.path : '';
    if (!target) return null; // the tool itself rejects it
    const home = ctx.home ?? os.homedir();
    const allowed = [...ctx.projectDirs, path.join(home, '.yuri')];
    if (allowed.some((d) => inside(target, d))) return null;
    return { kind: 'write_outside_projects', action: 'wants to write a file outside your project folders', target };
  }
  if (toolName === 'run_shell_command') {
    const cmd = typeof args.command === 'string' ? args.command : '';
    for (const [re, action] of DESTRUCTIVE_SHELL) {
      if (re.test(cmd)) return { kind: 'destructive_shell', action, target: cmd };
    }
  }
  return null;
}

/** A scheduled task runs unattended — nobody can approve it — so these are refused there. */
export function isDestructiveShell(cmd: string): boolean {
  return DESTRUCTIVE_SHELL.some(([re]) => re.test(cmd));
}

/** Unanswered approvals are denied after this — a tool call cannot wait forever. */
export const APPROVAL_TIMEOUT_MS = 2 * 60_000;

/**
 * With no window open nobody can see the toast, so a connector write is refused at
 * once instead of waiting out the timeout. Pure.
 */
export function noWindowReply(clients: number): 'reject' | null {
  return clients <= 0 ? 'reject' : null;
}

export type YuriApprovalRequest = PermissionRequest & { who: string };

interface Pending {
  request: YuriApprovalRequest;
  key: string;
  resolve: (reply: PermissionReply) => void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * Pending approvals for Yuri's own tool calls. Ids are prefixed so a reply can be
 * told apart from one meant for opencode. A broker may use a longer prefix (the
 * connector broker uses `yuri-conn-`); it must still start with PREFIX so owns()
 * routes the reply to Yuri's side.
 */
export class ApprovalBroker {
  static readonly PREFIX = 'yuri-';
  private pending = new Map<string, Pending>();
  /** "Always" answers, per session: kind + exact target. */
  private allowed = new Set<string>();

  constructor(
    private readonly timeoutMs = APPROVAL_TIMEOUT_MS,
    private readonly prefix = ApprovalBroker.PREFIX,
  ) {}

  static owns(id: string): boolean {
    return id.startsWith(ApprovalBroker.PREFIX);
  }

  isAllowed(need: ApprovalNeed): boolean {
    return this.allowed.has(`${need.kind}\u0000${need.target}`);
  }

  /** Open a request. `onOpen` publishes it (toast, notification); the promise settles on the answer. */
  request(
    need: ApprovalNeed,
    onOpen: (req: YuriApprovalRequest) => void,
    who = 'Yuri',
  ): Promise<PermissionReply> {
    const id = `${this.prefix}${crypto.randomUUID()}`;
    const key = `${need.kind}\u0000${need.target}`;
    const request: YuriApprovalRequest = {
      id, sessionId: '', directory: '', kind: need.kind, patterns: [need.target], always: [need.always ?? need.target],
      target: need.target, action: need.action, askedAt: Date.now(), who,
    };
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.reply(id, 'reject'), this.timeoutMs);
      this.pending.set(id, { request, key, resolve, timer });
      onOpen(request);
    });
  }

  /** Answer a request. False when the id is not a pending one of ours. */
  reply(id: string, reply: PermissionReply): boolean {
    const p = this.pending.get(id);
    if (!p) return false;
    clearTimeout(p.timer);
    this.pending.delete(id);
    if (reply === 'always') this.allowed.add(p.key);
    p.resolve(reply);
    return true;
  }

  list(): YuriApprovalRequest[] {
    return [...this.pending.values()].map((p) => p.request);
  }

  /** Session over: deny everything still waiting and forget "Always". */
  reset(): void {
    for (const id of [...this.pending.keys()]) this.reply(id, 'reject');
    this.allowed.clear();
  }
}
