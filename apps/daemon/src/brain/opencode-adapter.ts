// apps/daemon/src/brain/opencode-adapter.ts
//
// OpencodeBrain seen through the `Brain` contract. Kept apart from opencode-brain.ts and importing
// it for types only, so the router (and its singleton) loads even where a test mocks that module.

import type { OpencodeBrain } from './opencode-brain';
import type { Brain, BrainCapabilities, BrainStatus, ThinkerStatus } from './brain';

/** What opencode can do for the router (spec "Capabilities"). */
export const OPENCODE_CAPABILITIES: BrainCapabilities = {
  toolFreeRuns: true, approvals: 'cards', yuriTools: true, chooseSessionId: true, reportsCost: true, persistsAlways: true,
  enforcedReadonly: true, auditedEdits: true,
};

/**
 * OpencodeBrain as a `Brain`. Its own API stays as callers and tests use it today; the members
 * whose shapes differ in the contract are adapted here: `status` names the agent,
 * `openInTerminalCommand` is async and null instead of throwing, `listModels` is the flat list
 * with efforts (listModelOptions), and `ownsSession` is isOwnSession.
 */
export function opencodeAsBrain(b: OpencodeBrain): Brain {
  const named = (s: ThinkerStatus): BrainStatus => ({ ...s, agent: 'opencode' }) as BrainStatus;
  return {
    id: 'opencode',
    capabilities: OPENCODE_CAPABILITIES,
    get status() { return named(b.status); },
    setOnStatusChange: (fn) => b.setOnStatusChange((s) => fn(named(s))),
    warm: () => b.warm(),
    shutdown: () => b.shutdown(),
    attemptThink: (req) => b.attemptThink(req),
    summarise: (text, maxChars, opts) => b.summarise(text, maxChars, opts),
    runJob: (task, cwd, opts) => b.runJob(task, cwd, opts),
    takeUsage: (ids) => b.takeUsage(ids),
    reopenUsage: (id) => b.reopenUsage(id),
    get onSpend() { return b.onSpend; },
    set onSpend(fn) { b.onSpend = fn; },
    get onPermission() { return b.onPermission; },
    set onPermission(fn) { b.onPermission = fn; },
    get onPermissionResolved() { return b.onPermissionResolved; },
    set onPermissionResolved(fn) { b.onPermissionResolved = fn; },
    get onForm() { return b.onForm; },
    set onForm(fn) { b.onForm = fn; },
    get onFormResolved() { return b.onFormResolved; },
    set onFormResolved(fn) { b.onFormResolved = fn; },
    listPermissions: () => b.listPermissions(),
    replyPermission: (id, reply) => b.replyPermission(id, reply),
    ownsPermission: (id) => b.ownsPermission(id),
    ownsForm: (id) => b.ownsForm(id),
    ownsSession: (id) => b.isOwnSession(id),
    listForms: () => b.listForms(),
    replyForm: (id, answers) => b.replyForm(id, answers as Record<string, string | string[]>),
    sessionInfo: (sid) => b.sessionInfo(sid),
    sessionKind: (sid) => b.sessionKind(sid),
    sessionWorkers: (sid) => b.sessionWorkers(sid),
    digestSession: (sid, dir) => b.digestSession(sid, dir),
    openInTerminalCommand: async (sid, dir) => {
      try { return b.openInTerminalCommand(sid, dir); } catch { return null; }
    },
    listModels: () => b.listModelOptions(),
  };
}
