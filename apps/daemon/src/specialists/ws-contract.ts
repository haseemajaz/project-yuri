import type { HistoryPage, HistoryQuery, HistoryRow } from '@yuri/memory-engine';
import type { DecisionRow, PolicyRule, ReasonType, SpecialistDecisionStore } from '@yuri/memory-engine';
import { HARD_LINE_SUMMARY, splitCommand } from './hard-lines';
import { DEFAULT_RULES, defaultRuleKey, defaultRulesFor, validateRuleInput } from './rules';
import os from 'node:os';
import type { Specialist } from '@yuri/shared-types';
import type { SpecialistService } from './service';
import path from 'node:path';
import type { ImportOffer } from './import';
import { changedOnDisk } from './import';

export const SPECIALIST_TYPES = new Set([
  'get_specialists', 'get_specialist_imports', 'dismiss_specialist_import', 'create_specialist', 'update_specialist', 'delete_specialist',
  'set_specialist_enabled', 'undo_specialist_change', 'get_specialist_history',
  'get_specialist_decisions', 'set_decision_verdict', 'delete_specialist_rule', 'mark_decisions_seen',
  'mark_specialist_changes_seen', 'add_specialist_rule', 'update_specialist_rule', 'set_default_rule',
]);

export interface DecisionMessageDeps {
  decisions: Pick<SpecialistDecisionStore, 'page' | 'get' | 'setVerdict' | 'rules' | 'addRule' | 'updateRule' | 'deleteRule'>;
  markSeen(): number;
  broadcastPolicy(): void;
  /** Sends a changed row to every window (its verdict buttons go away). */
  broadcastDecision?(row: DecisionRow): void;
  markChangesSeen?(): void;
  /** The home folder, for `~` in a folder rule (tests pass their own). */
  home?: string;
  /** Switches one shipped default on or off (kv `specialist_defaults_off`). */
  setDefaultEnabled?(key: string, enabled: boolean): void;
}

/**
 * The rule a verdict on this decision saves, or null when it would be too broad: a compound command
 * (rules match each part, so it could never match), a target cut at 120 characters (a prefix of it
 * would cover far more), or an edit/read with no real path (its folder would be "." — every path).
 */
export function verdictPattern(row: Pick<DecisionRow, 'kind' | 'target'>): string | null {
  const target = row.target.trim();
  if (!target || target.length >= 120) return null;
  if (row.kind === 'shell') {
    const split = splitCommand(target);
    return split.parseable && split.parts.length === 1 ? split.parts[0]! : null;
  }
  if (row.kind === 'edit' || row.kind === 'read') {
    const first = target.split(',')[0]!.trim();
    if (!path.isAbsolute(first)) return null;
    const dir = path.dirname(first);
    return dir === path.parse(dir).root ? null : dir;
  }
  // Tool rules match by tool NAME: a row whose target is a path or text, not a tool name, cannot become one.
  return /^[A-Za-z0-9_.:-]+$/.test(target) ? target : null;
}
export interface ImportMessageDeps { offers(): ImportOffer[]; dismiss(path: string): void }

export type { HistoryPage, HistoryQuery, HistoryRow };
export type SpecialistHistoryPage = HistoryPage;

export function specialistPolicyMessage(store: Pick<SpecialistDecisionStore, 'rules'>, decisionsSeenAt?: number, defaultsOff: ReadonlySet<string> = new Set()): {
  type: 'specialist_policy'; rules: PolicyRule[]; decisionsSeenAt?: number;
  builtins: {
    hardLines: readonly string[];
    defaults: Array<{ key: string; kind: string; pattern: string; decision: 'allow' | 'deny'; editorsOnly: boolean; enabled: boolean }>;
  };
} {
  // Every rule that lives in code, for Team → Rules: hard lines (locked — the safety floor) and the shipped
  // defaults (each can be switched off; the user's own rules already outrank them).
  const readonlyDefaults = new Set(defaultRulesFor('readonly').map(defaultRuleKey));
  return {
    type: 'specialist_policy', rules: store.rules(), ...(decisionsSeenAt !== undefined ? { decisionsSeenAt } : {}),
    builtins: {
      hardLines: HARD_LINE_SUMMARY,
      defaults: DEFAULT_RULES.map((r) => {
        const key = defaultRuleKey(r);
        return { key, kind: r.kind, pattern: r.pattern, decision: r.decision, editorsOnly: !readonlyDefaults.has(key), enabled: !defaultsOff.has(key) };
      }),
    },
  };
}

const isString = (value: unknown): value is string => typeof value === 'string' && value.length > 0;
const requestId = (payload: any): string => typeof payload?.requestId === 'string' ? payload.requestId : '';

export function specialistsStateMessage(svc: SpecialistService, read?: (path: string) => string | null, seenChangesAt?: number): {
  type: 'specialists_state';
  specialists: Array<Specialist & { changedOnDisk?: boolean }>;
  changedByYuri: ReturnType<SpecialistService['changedByYuri']>;
  seenChangesAt?: number;
} {
  return {
    type: 'specialists_state',
    specialists: svc.list().map((s) => read && s.source ? { ...s, changedOnDisk: changedOnDisk(s, read) } : s),
    changedByYuri: svc.changedByYuri(Date.now() - 7 * 24 * 60 * 60 * 1000),
    ...(seenChangesAt !== undefined ? { seenChangesAt } : {}),
  };
}

/** Handles roster operations and replies only to their requesting window. */
export async function handleSpecialistMessage(
  svc: SpecialistService,
  history: (query: HistoryQuery) => HistoryPage,
  payload: any,
  reply: (message: object) => void,
  decisionDeps?: DecisionMessageDeps,
  importDeps?: ImportMessageDeps,
): Promise<boolean> {
  const type = payload?.type;
  if (typeof type !== 'string' || !SPECIALIST_TYPES.has(type)) return false;
  const req = requestId(payload);
  const operation = (ok: boolean, fields: Record<string, unknown> = {}) =>
    reply({ type: 'specialist_op_result', requestId: req, ok, ...fields });

  switch (type) {
    case 'get_specialists':
      reply(specialistsStateMessage(svc));
      return true;
    case 'get_specialist_imports':
      reply({ type: 'specialist_imports', requestId: req, offers: importDeps?.offers() ?? [] }); return true;
    case 'dismiss_specialist_import':
      if (isString(payload.path)) importDeps?.dismiss(payload.path);
      return true;
    case 'create_specialist': {
      // Read beside `input` too: the form once sent it there and every import was saved with no source.
      const supplied = payload.input?.source ?? payload.source;
      const offer = importDeps?.offers().find((o) => o.path === supplied?.path && o.sha256 === supplied?.sha256);
      const input = payload.input && typeof payload.input === 'object' ? { ...payload.input, source: undefined } : payload.input;
      const result = await svc.create(input, 'user', typeof payload.reason === 'string' ? payload.reason : 'created', offer ? { kind: offer.kind, path: offer.path, sha256: offer.sha256, importedAt: Date.now() } : undefined);
      operation(result.ok, result.ok ? { id: result.specialist.id } : { errors: result.errors });
      return true;
    }
    case 'update_specialist': {
      if (!isString(payload.id)) { operation(false, { errors: { id: 'Which specialist?' } }); return true; }
      // A reviewed "Changed on disk" update names the file's new hash; only a live offer for it is taken.
      const offer = payload.source ? importDeps?.offers().find((o) => o.path === payload.source?.path && o.sha256 === payload.source?.sha256) : undefined;
      const result = await svc.update(payload.id, payload.patch, 'user', typeof payload.reason === 'string' ? payload.reason : 'updated',
        offer ? { kind: offer.kind, path: offer.path, sha256: offer.sha256, importedAt: Date.now() } : undefined);
      operation(result.ok, result.ok ? { id: result.specialist.id } : { id: payload.id, errors: result.errors });
      return true;
    }
    case 'delete_specialist':
      if (!isString(payload.id)) { operation(false, { errors: { id: 'Which specialist?' } }); return true; }
      operation(svc.remove(payload.id), { id: payload.id });
      return true;
    case 'set_specialist_enabled':
      if (!isString(payload.id) || typeof payload.enabled !== 'boolean') { operation(false, { errors: { id: 'Specialist and enabled state are required' } }); return true; }
      operation(svc.setEnabled(payload.id, payload.enabled, 'user'), { id: payload.id });
      return true;
    case 'undo_specialist_change': {
      if (!isString(payload.versionId)) { operation(false, { errors: { versionId: 'Which change?' } }); return true; }
      const result = svc.undo(payload.versionId);
      operation(result.ok, result.ok ? { id: result.specialist?.id } : { errors: { versionId: result.error } });
      return true;
    }
    case 'get_specialist_history': {
      const query: HistoryQuery = {
        ...(isString(payload.specialistId) ? { specialistId: payload.specialistId } : {}),
        ...(typeof payload.before === 'number' && Number.isFinite(payload.before) ? { before: payload.before } : {}),
        limit: typeof payload.limit === 'number' && Number.isFinite(payload.limit) ? Math.max(1, Math.min(200, Math.floor(payload.limit))) : 50,
      };
      const page = history(query);
      reply({ type: 'specialist_history', requestId: req, rows: page.rows, hasMore: page.hasMore });
      return true;
    }
    case 'get_specialist_decisions': {
      if (!decisionDeps) { operation(false, { errors: { decisions: 'Decisions are unavailable.' } }); return true; }
      const limit = typeof payload.limit === 'number' && Number.isFinite(payload.limit) ? Math.max(1, Math.min(200, Math.floor(payload.limit))) : 50;
      const query = {
        ...(isString(payload.specialistId) ? { specialistId: payload.specialistId } : {}),
        ...(typeof payload.before === 'number' && Number.isFinite(payload.before) ? { before: payload.before } : {}),
        ...(typeof payload.reasonType === 'string' && ['hard_line','grant','rule','verdict_rule','brain','brain_timeout','cap','headless'].includes(payload.reasonType) ? { reasonType: payload.reasonType as ReasonType } : {}),
        limit,
      };
      const page = decisionDeps.decisions.page(query);
      reply({ type: 'specialist_decisions', requestId: req, rows: page.rows, hasMore: page.hasMore, request: query });
      return true;
    }
    case 'set_decision_verdict': {
      if (!decisionDeps || !isString(payload.id) || !['wrong', 'always_fine'].includes(payload.verdict)) { operation(false, { errors: { verdict: 'Choose a valid decision and verdict.' } }); return true; }
      const row = decisionDeps.decisions.get(payload.id);
      if (!row) { operation(false, { errors: { verdict: 'That decision could not be found.' } }); return true; }
      if (row.reasonType === 'hard_line') { operation(false, { errors: { verdict: 'That one is always yours to decide.' } }); return true; }
      // One verdict per decision: a second click once stored an allow AND a deny for the same pattern.
      if (row.verdict) { operation(false, { errors: { verdict: 'You already answered that one.' } }); return true; }
      const pattern = verdictPattern(row);
      if (!pattern) { operation(false, { errors: { verdict: "That one is too broad to remember as a rule. I'll keep asking about it." } }); return true; }
      const updated = decisionDeps.decisions.setVerdict(payload.id, payload.verdict);
      if (!updated) { operation(false, { errors: { verdict: 'That decision could not be updated.' } }); return true; }
      // The newest verdict on a pattern replaces any older one, so rules never pile up or contradict.
      for (const old of decisionDeps.decisions.rules()) {
        if (old.source === 'user_verdict' && old.kind === row.kind && old.pattern === pattern) decisionDeps.decisions.deleteRule(old.id);
      }
      decisionDeps.decisions.addRule({
        kind: row.kind, pattern, decision: payload.verdict === 'always_fine' ? 'allow' : 'deny', source: 'user_verdict',
      });
      operation(true, { id: payload.id }); decisionDeps.broadcastPolicy(); decisionDeps.broadcastDecision?.(updated);
      return true;
    }
    case 'set_default_rule': {
      // Only shipped defaults have keys; hard lines have none and cannot be switched off.
      if (!decisionDeps?.setDefaultEnabled || !isString(payload.key) || typeof payload.enabled !== 'boolean'
        || !DEFAULT_RULES.some((r) => defaultRuleKey(r) === payload.key)) {
        operation(false, { errors: { rule: 'That built-in rule cannot be changed.' } }); return true;
      }
      decisionDeps.setDefaultEnabled(payload.key, payload.enabled);
      operation(true, { id: payload.key }); decisionDeps.broadcastPolicy();
      return true;
    }
    case 'add_specialist_rule':
    case 'update_specialist_rule': {
      if (!decisionDeps) { operation(false, { errors: { rule: 'Rules are unavailable.' } }); return true; }
      const adding = type === 'add_specialist_rule';
      const current = adding ? null : decisionDeps.decisions.rules().find((r) => r.id === payload.id) ?? null;
      if (!adding && !current) { operation(false, { errors: { rule: 'That rule could not be found.' } }); return true; }
      // An edit keeps the rule's kind; everything goes through the same checks as a new rule.
      const draft = adding ? payload.rule : { pattern: current!.pattern, decision: current!.decision, specialistId: current!.specialistId ?? null, ...(payload.patch ?? {}), kind: current!.kind };
      const checked = validateRuleInput(draft, decisionDeps.home ?? os.homedir());
      if (!checked.ok) { operation(false, { errors: { rule: checked.error } }); return true; }
      if (checked.rule.specialistId && !svc.get(checked.rule.specialistId)) { operation(false, { errors: { rule: 'That specialist no longer exists.' } }); return true; }
      const saved = adding
        ? decisionDeps.decisions.addRule({ ...checked.rule, source: 'user_edit' })
        : decisionDeps.decisions.updateRule(current!.id, { pattern: checked.rule.pattern, decision: checked.rule.decision, specialistId: checked.rule.specialistId ?? null });
      if (!saved) { operation(false, { errors: { rule: 'That rule could not be saved.' } }); return true; }
      operation(true, { id: saved.id }); decisionDeps.broadcastPolicy();
      return true;
    }
    case 'delete_specialist_rule': {
      if (!decisionDeps || !isString(payload.id)) { operation(false, { errors: { id: 'Which rule?' } }); return true; }
      const deleted = decisionDeps.decisions.deleteRule(payload.id);
      operation(deleted, deleted ? { id: payload.id } : { errors: { id: 'That rule could not be found.' } });
      if (deleted) decisionDeps.broadcastPolicy();
      return true;
    }
    case 'mark_decisions_seen':
      if (decisionDeps) {
        decisionDeps.markSeen();
        decisionDeps.broadcastPolicy();
      }
      return true;
    case 'mark_specialist_changes_seen':
      if (decisionDeps?.markChangesSeen) {
        decisionDeps.markChangesSeen();
      }
      return true;
  }
  return false;
}
