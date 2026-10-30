import { randomUUID } from 'node:crypto';
import { getDb, type DB } from './db';

export type DecisionKind = 'edit' | 'shell' | 'read' | 'connector' | 'subagent' | 'other';
export type DecisionValue = 'allow' | 'deny' | 'user';
export type ReasonType = 'hard_line' | 'grant' | 'rule' | 'verdict_rule' | 'brain' | 'brain_timeout' | 'cap' | 'headless';
export interface DecisionRow { id: string; at: number; runId: string; specialistId: string; kind: DecisionKind; target: string; decision: DecisionValue; reasonType: ReasonType; reason: string; verdict: null | 'wrong' | 'always_fine'; costUsd: number | null }
export interface PolicyRule { id: string; kind: DecisionKind; pattern: string; decision: 'allow' | 'deny'; source: 'user_verdict' | 'user_edit' | 'default'; createdAt: number }

const DECISION_COLUMNS = 'id, at, run_id, specialist_id, kind, target, decision, reason_type, reason, verdict, cost_usd';
function mapDecision(r: any): DecisionRow { return { id:r.id, at:r.at, runId:r.run_id, specialistId:r.specialist_id, kind:r.kind, target:r.target, decision:r.decision, reasonType:r.reason_type, reason:r.reason, verdict:r.verdict, costUsd:r.cost_usd }; }
function mapRule(r: any): PolicyRule { return { id:r.id, kind:r.kind, pattern:r.pattern, decision:r.decision, source:r.source, createdAt:r.created_at }; }

export class SpecialistDecisionStore {
  constructor(private db: DB = getDb()) {}
  record(r: Omit<DecisionRow, 'id' | 'verdict'>): DecisionRow {
    const row: DecisionRow = { ...r, id:`sd_${randomUUID()}`, verdict:null };
    this.db.prepare(`INSERT INTO specialist_decisions (${DECISION_COLUMNS}) VALUES (@id,@at,@runId,@specialistId,@kind,@target,@decision,@reasonType,@reason,@verdict,@costUsd)`).run({ ...row, run_id:row.runId, specialist_id:row.specialistId, reason_type:row.reasonType, cost_usd:row.costUsd });
    return row;
  }
  page(q: { specialistId?: string; reasonType?: ReasonType; before?: number; limit?: number }): { rows: DecisionRow[]; hasMore: boolean } {
    const limit = Math.max(1, Math.min(200, Math.trunc(q.limit ?? 50) || 50));
    const where: string[] = []; const args: unknown[] = [];
    if (q.specialistId) { where.push('specialist_id = ?'); args.push(q.specialistId); }
    if (q.reasonType) { where.push('reason_type = ?'); args.push(q.reasonType); }
    if (q.before !== undefined) { where.push('at < ?'); args.push(q.before); }
    const rows = this.db.prepare(`SELECT ${DECISION_COLUMNS} FROM specialist_decisions ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY at DESC, id DESC LIMIT ?`).all(...args, limit + 1) as any[];
    const safe = rows.flatMap((r) => { try { return [mapDecision(r)]; } catch { return []; } });
    return { rows:safe.slice(0, limit), hasMore:safe.length > limit };
  }
  get(id: string): DecisionRow | null { const r = this.db.prepare(`SELECT ${DECISION_COLUMNS} FROM specialist_decisions WHERE id = ?`).get(id) as any; return r ? mapDecision(r) : null; }
  setVerdict(id: string, verdict: 'wrong' | 'always_fine'): DecisionRow | null {
    if (!this.db.prepare('UPDATE specialist_decisions SET verdict = ? WHERE id = ?').run(verdict,id).changes) return null;
    return this.get(id);
  }
  rules(): PolicyRule[] { return (this.db.prepare('SELECT * FROM specialist_policy ORDER BY created_at, id').all() as any[]).flatMap((r) => { try { return [mapRule(r)]; } catch { return []; } }); }
  addRule(r: Omit<PolicyRule, 'id' | 'createdAt'>): PolicyRule {
    const row: PolicyRule = { ...r, id:`spr_${randomUUID()}`, createdAt:Date.now() };
    this.db.prepare('INSERT INTO specialist_policy (id,kind,pattern,decision,source,created_at) VALUES (?,?,?,?,?,?)').run(row.id,row.kind,row.pattern,row.decision,row.source,row.createdAt);
    return row;
  }
  deleteRule(id: string): boolean { return this.db.prepare('DELETE FROM specialist_policy WHERE id = ?').run(id).changes > 0; }
  prune(olderThanMs: number, now = Date.now()): number { return this.db.prepare('DELETE FROM specialist_decisions WHERE at < ?').run(now - olderThanMs).changes; }
}
