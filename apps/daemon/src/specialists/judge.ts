import { localDayKey, type DecisionRow, type DecisionValue, type ReasonType, type SpecialistDecisionStore } from '@yuri/memory-engine';
import type { BrainId } from '../brain/brain-choice';
import type { BrainRouter } from '../brain/brain-router';
import type { SpecialistService } from './service';
import { hardLine, normalizeRequest } from './hard-lines';
import { defaultRulesFor, folderGrant, guidanceFor, matchRule, projectScriptRules, rulesFor } from './rules';
import { judgePrompt, parseVerdict } from './judge-prompt';
import { redactGrants } from '../job-progress';

// The CLI brains' budget; the router gives opencode more (its first chunk takes 20–40 s).
export const JUDGE_RUN_CAP = 20, JUDGE_DAILY_CAP = 60, JUDGE_TIMEOUT_MS = 30_000;
export interface JudgeOutcome { decision: DecisionValue; reasonType: ReasonType; reason: string; rowId: string }
export class SpecialistJudge {
  private byRun = new Map<string, number>(); private byDay = new Map<string, number>();
  constructor(private d: { store: SpecialistDecisionStore; brain: Pick<BrainRouter, 'judge'>; specialists: Pick<SpecialistService, 'get'>; home: string; realpath: (p: string) => string; readJson: (p: string) => unknown; shellJudgeable: (agent: BrainId) => boolean; broadcast: (row: DecisionRow) => void; now?: () => number; defaultsOff?: () => ReadonlySet<string> }) {}
  async decide(run: { runId: string; specialistId: string; agent: BrainId; task: string; cwd: string; recentLog: string[]; headless?: boolean; shellJudgeable?: boolean }, toolName: string, input: unknown): Promise<JudgeOutcome> {
    const spec = this.d.specialists.get(run.specialistId);
    if (!spec) return this.record(run, { kind: 'other', tool: toolName, target: toolName, paths: [], cwd: run.cwd }, 'user', 'headless', 'Specialist unavailable');
    const request = normalizeRequest(toolName, input, run.cwd, this.d.home);
    const emit = (decision: DecisionValue, type: ReasonType, reason: string) =>
      this.record(run, request, decision, run.headless && decision === 'user' && type !== 'hard_line' ? 'headless' : type, reason);
    const hit = hardLine(request, { folders: spec.folders, home: this.d.home }, this.d.realpath);
    if (hit) return emit('user', 'hard_line', hit.reason);
    if (request.kind === 'shell' && !(run.shellJudgeable ?? this.d.shellJudgeable(run.agent))) return emit('user', 'hard_line', 'commands ask you on this agent');
    if (request.kind === 'subagent') return emit('user', 'hard_line', 'sub-agent requests ask you');
    if (folderGrant(request, spec, this.d.realpath)) return emit('allow', 'grant', 'Inside the specialist folders');
    const scripts = spec.permission === 'readonly' ? [] : projectScriptRules(run.cwd, this.d.readJson);
    const stored = this.d.store.rules();
    // Only the user's rules for every specialist or for this one; guidance goes to the judge, not the matcher.
    const rules = [...rulesFor(stored, spec.id), ...defaultRulesFor(spec.permission, this.d.defaultsOff?.() ?? new Set()).map((r: any) => ({ ...r, id: 'default', source: 'default', createdAt: 0 })), ...scripts.map((r: any) => ({ ...r, id: 'project', source: 'default', createdAt: 0 }))];
    const rule = matchRule(request, rules);
    if (rule) return emit(rule.decision, rule.source === 'default' ? 'rule' : 'verdict_rule', `Matched ${rule.pattern}`);
    const now = this.d.now?.() ?? Date.now(), day = localDayKey(now);
    if ((this.byRun.get(run.runId) ?? 0) >= JUDGE_RUN_CAP || (this.byDay.get(day) ?? 0) >= JUDGE_DAILY_CAP) return emit('user', 'cap', 'Judgment limit reached');
    this.byRun.set(run.runId, (this.byRun.get(run.runId) ?? 0) + 1); this.byDay.set(day, (this.byDay.get(day) ?? 0) + 1);
    try {
      const result = await this.d.brain.judge(judgePrompt({ specialist: spec, task: run.task, request, recentLog: run.recentLog, guidance: guidanceFor(stored, spec.id) }), { specialistId: spec.id, runId: run.runId, timeoutMs: JUDGE_TIMEOUT_MS });
      if (!result) return emit('user', 'brain_timeout', 'Yuri could not reach a judgment');
      const verdict = parseVerdict(result.text);
      return verdict ? this.record(run, request, verdict.decision, 'brain', verdict.reason, result.costUsd) : emit('user', 'brain_timeout', 'Yuri could not parse a judgment');
    } catch { return emit('user', 'brain_timeout', 'Yuri could not reach a judgment'); }
  }
  private record(run: { runId: string; specialistId: string }, request: { kind: any; target: string; tool?: string; paths?: string[]; cwd?: string }, decision: DecisionValue, reasonType: ReasonType, reason: string, costUsd: number | null = null): JudgeOutcome {
    const target = redactGrants(request.target.replace(/\s+/g, ' ').trim()).slice(0, 120);
    const row = this.d.store.record({ at: this.d.now?.() ?? Date.now(), runId: run.runId, specialistId: run.specialistId, kind: request.kind, target, decision, reasonType, reason: reason.slice(0, 300), costUsd });
    this.d.broadcast(row); return { decision, reasonType, reason, rowId: row.id };
  }
}
