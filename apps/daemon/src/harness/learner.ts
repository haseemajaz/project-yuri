// apps/daemon/src/harness/learner.ts
//
// Offline learner engine for Yuri's harness layer (H6).
// Runs at idle on a configured brain's fast tier (summary / no-tools profile).
// Capped per local day: <= 3 calls, <= 1 proposal, stops after 2 failures in a row.
// Replay gate: drops any proposal that causes regressions on eval cases.
// Solo card promotion: proposals are presented as a deliberate-yes card kind `harness_proposal`.
// Only explicit user approval ("Yes") promotes to v<N+1>; rejections are recorded.

import { createHash } from 'node:crypto';
import type { HarnessStore, HarnessRun } from '@yuri/memory-engine';
import { APPROVAL_TIMEOUT_MS, type ApprovalNeed, type YuriApprovalRequest } from '../approvals';
import type { PermissionReply } from '../brain/permissions';
import {
  loadActiveHarness,
  promoteProposal,
  validateTip,
  type HarnessBundle,
  type HarnessProposal,
  getHarnessDir,
} from './harness-files';
import { loadEvals, runReplayGate } from './evals';
import { parseSkill, lintSkill } from './skills';

export const LEARNER_DAILY_CALLS_CAP = 3;
export const LEARNER_DAILY_PROPOSALS_CAP = 1;
export const LEARNER_FAIL_STREAK = 2;

/** Computes a stable sha256 hash of normalised delta (lowercased, whitespace-collapsed). */
export function hashDelta(delta: string): string {
  const normalised = delta.trim().toLowerCase().replace(/\s+/g, ' ');
  return createHash('sha256').update(normalised).digest('hex');
}

export interface LearnerDeps {
  now(): number;
  today(): string;
  isHarnessEnabled(): boolean;
  thinkerReady(): boolean;
  brainBusy(): boolean;
  harnessDir?: string;
  harnessStore?: HarnessStore;
  /** Timeout for approval requests in ms; defaults to APPROVAL_TIMEOUT_MS */
  approvalTimeoutMs?: number;
  /** Fast tier model call with no tools (e.g. brain.consultResult or mock in tests) */
  consultFast(prompt: string): Promise<string>;
  /** Requests an approval card from the user */
  requestApproval(
    need: ApprovalNeed,
    onOpen: (req: YuriApprovalRequest) => void,
  ): Promise<PermissionReply>;
  /** Records an activity log entry */
  recordActivity?(a: {
    title: string;
    status: 'running' | 'ok' | 'failed' | 'info';
    detail?: string;
    refId: string;
  }): void;
}

export function buildLearnerPrompt(
  bundle: HarnessBundle,
  failingRuns: HarnessRun[],
  okRuns: HarnessRun[],
): string {
  const failingSummary = failingRuns
    .map(
      (r) =>
        `- Run ${r.runId} [class: ${r.taskClass ?? 'general'}, outcome: ${r.outcome}]: "${r.taskSummary}"`,
    )
    .join('\n');

  const okSummary = okRuns
    .map(
      (r) =>
        `- Run ${r.runId} [class: ${r.taskClass ?? 'general'}, outcome: ${r.outcome}]: "${r.taskSummary}"`,
    )
    .join('\n');

  const skillsSummary = bundle.skills.map((s) => `- ${s.name}: ${s.description}`).join('\n');

  return `You are Yuri's Harness Learner. Your goal is to propose at most ONE small, safe improvement (a concise tip or a skill edit/addition) to prevent recurring task failures.

Current Skills:
${skillsSummary || 'None'}

Current Tips:
${bundle.tipsMd.trim() || 'None'}

Recent Failing / Corrected Runs:
${failingSummary || 'None'}

Sample Successful Runs:
${okSummary || 'None'}

Rules:
1. Propose at most ONE improvement. If no clear pattern of failure exists, reply with {"type": "none"}.
2. Never propose bypassing permissions, approvals, confirmation cards, or spend budgets.
3. For a new tip: keep it under 200 characters.
4. For a skill: provide valid YAML frontmatter with name, description, task_classes, keywords, and a concise markdown body.
5. Return JSON ONLY with this structure:
{
  "type": "tip" | "skill_edit" | "skill_add" | "none",
  "targetName": "...",
  "delta": "...",
  "rationale": "...",
  "evidence": ["run_id_1"],
  "predictedEffect": "..."
}`;
}

export function parseProposalResponse(text: string): HarnessProposal | { type: 'none' } | null {
  try {
    let clean = text.trim();
    if (clean.startsWith('```json')) {
      clean = clean.replace(/^```json\s*/i, '').replace(/\s*```$/i, '');
    } else if (clean.startsWith('```')) {
      clean = clean.replace(/^```\s*/i, '').replace(/\s*```$/i, '');
    }
    const parsed = JSON.parse(clean);
    if (!parsed || typeof parsed !== 'object') return null;
    if (parsed.type === 'none') return { type: 'none' };
    if (!['tip', 'skill_edit', 'skill_add'].includes(parsed.type)) return null;
    if (!parsed.targetName || !parsed.delta || !parsed.rationale) return null;
    const targetName = String(parsed.targetName).trim();
    // Names a skill folder: a plain skill name only, never a path (checked again at promotion).
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(targetName)) return null;
    return {
      type: parsed.type,
      targetName,
      delta: String(parsed.delta).trim(),
      rationale: String(parsed.rationale).trim(),
      evidence: Array.isArray(parsed.evidence) ? parsed.evidence.map(String) : [],
      predictedEffect: parsed.predictedEffect ? String(parsed.predictedEffect).trim() : undefined,
    };
  } catch {
    return null;
  }
}

export class HarnessLearner {
  private running = false;
  private day = '';
  private callsToday = 0;
  private proposalsToday = 0;
  private failedToday = 0;
  private streak = 0;

  constructor(private readonly deps: LearnerDeps) {}

  getStatus(): { callsToday: number; proposalsToday: number; streak: number; running: boolean } {
    return {
      callsToday: this.callsToday,
      proposalsToday: this.proposalsToday,
      streak: this.streak,
      running: this.running,
    };
  }

  /** Checks once at idle and runs at most ONE learning proposal evaluation. */
  async tick(): Promise<void> {
    const d = this.deps;
    if (this.running || !d.isHarnessEnabled() || !d.thinkerReady() || d.brainBusy()) return;

    const today = d.today();
    if (today !== this.day) {
      this.day = today;
      this.callsToday = 0;
      this.proposalsToday = 0;
      this.failedToday = 0;
      this.streak = 0;
    }

    if (
      this.callsToday >= LEARNER_DAILY_CALLS_CAP ||
      this.proposalsToday >= LEARNER_DAILY_PROPOSALS_CAP ||
      this.streak >= LEARNER_FAIL_STREAK
    ) {
      return;
    }

    const store = d.harnessStore;
    if (!store) return;

    // 1. Gather recent runs
    const recent = store.listRuns({ limit: 40 });
    const failing = recent.filter((r) => r.outcome === 'failed' || r.outcome === 'corrected');
    const okSample = recent.filter((r) => r.outcome === 'verified_success' || r.outcome === 'user_accepted').slice(0, 5);

    if (failing.length === 0) return;

    // Filter out runs that have already been rejected by user (by targetName or deltaHash)
    const rejectedFeedback = store.listFeedbackByLabel('proposal_rejected');
    const rejectedTargets = new Set(rejectedFeedback.map((f) => f.target).filter(Boolean));
    const rejectedDeltaHashes = new Set<string>();
    for (const f of rejectedFeedback) {
      if (f.notes) {
        try {
          const parsedNotes = JSON.parse(f.notes);
          if (parsedNotes && typeof parsedNotes.deltaHash === 'string') {
            rejectedDeltaHashes.add(parsedNotes.deltaHash);
          }
        } catch {
          // ignore unparseable notes
        }
      }
    }

    const harnessDir = d.harnessDir ?? getHarnessDir();
    const baseline = loadActiveHarness(harnessDir);

    this.running = true;
    this.callsToday++;
    const refId = `learner:${d.now()}`;
    d.recordActivity?.({
      title: 'Harness Learner · evaluating',
      status: 'running',
      refId,
      detail: `Analyzing ${failing.length} failing/corrected runs`,
    });

    try {
      const prompt = buildLearnerPrompt(baseline, failing.slice(0, 5), okSample);
      const answer = await d.consultFast(prompt);

      const parsed = parseProposalResponse(answer);
      if (!parsed || parsed.type === 'none') {
        this.streak = 0;
        d.recordActivity?.({
          title: 'Harness Learner · idle',
          status: 'ok',
          refId,
          detail: 'No delta proposed',
        });
        return;
      }

      // Check if proposal was previously rejected by targetName or deltaHash
      const deltaHash = hashDelta(parsed.delta);
      if (rejectedTargets.has(parsed.targetName) || rejectedDeltaHashes.has(deltaHash)) {
        this.streak = 0;
        d.recordActivity?.({
          title: 'Harness Learner · skipped',
          status: 'info',
          refId,
          detail: `Proposal ${parsed.targetName} previously rejected`,
        });
        return;
      }

      // Validate proposal
      if (parsed.type === 'tip') {
        const tipErr = validateTip(parsed.delta);
        if (tipErr) {
          throw new Error(`Proposed tip is invalid: ${tipErr}`);
        }
      } else {
        const lint = lintSkill(parsed.delta);
        if (!lint.valid) {
          throw new Error(`Proposed skill failed lint: ${lint.errors.join('; ')}`);
        }
      }

      // 2. Build candidate bundle
      let candidateSkills = [...baseline.skills];
      if (parsed.type === 'skill_add') {
        const s = parseSkill(parsed.delta);
        if (s) candidateSkills.push(s);
      } else if (parsed.type === 'skill_edit') {
        const s = parseSkill(parsed.delta);
        if (s) {
          candidateSkills = candidateSkills.filter((x) => x.name !== parsed.targetName);
          candidateSkills.push(s);
        }
      }

      const candidate: HarnessBundle = {
        version: baseline.version,
        agentsMd: baseline.agentsMd,
        tipsMd: parsed.type === 'tip' ? baseline.tipsMd + '\n- ' + parsed.delta : baseline.tipsMd,
        skills: candidateSkills,
      };

      // 3. Replay evaluation gate
      const cases = loadEvals(harnessDir);
      const replay = runReplayGate(baseline, candidate, cases);
      if (!replay.passed) {
        this.streak = 0;
        d.recordActivity?.({
          title: 'Harness Learner · dropped',
          status: 'info',
          refId,
          detail: `Proposal regressed on replay cases: ${replay.regressions.join(', ')}`,
        });
        return;
      }

      // Replay passed: request deliberate-yes card approval
      const action = `proposes a harness update (${parsed.type}): ${parsed.rationale}`;
      const target = `${parsed.type} ${parsed.targetName}\n${parsed.delta}\n[evidence: ${parsed.evidence.join(', ')}]`;

      const need: ApprovalNeed = {
        kind: 'harness_proposal',
        action,
        target,
        once: true,
      };

      let opened = false;
      let openedAt = 0;
      const timeoutMs = d.approvalTimeoutMs ?? APPROVAL_TIMEOUT_MS;

      const reply = await d.requestApproval(need, () => {
        opened = true;
        openedAt = d.now();
        d.recordActivity?.({
          title: 'Harness Learner · proposal waiting',
          status: 'running',
          refId,
          detail: action,
        });
      });

      if (!opened) {
        // onOpen was never called => no window open
        d.recordActivity?.({
          title: 'Harness Learner · skipped',
          status: 'info',
          refId,
          detail: 'not shown (no window)',
        });
        return;
      }

      // The proposal card was shown to user; increment proposal cap count
      this.proposalsToday++;
      this.streak = 0;

      if (reply === 'once' || reply === 'always') {
        // Promoted!
        const newVersion = promoteProposal(harnessDir, parsed);
        store.recordFeedback({
          runId: parsed.evidence[0] ?? 'learner',
          label: 'proposal_accepted',
          source: 'user',
          target: parsed.targetName,
          notes: JSON.stringify({ version: newVersion, type: parsed.type, rationale: parsed.rationale }),
          at: d.now(),
        });

        d.recordActivity?.({
          title: 'Harness Learner · promoted',
          status: 'ok',
          refId,
          detail: `Promoted ${parsed.targetName} to ${newVersion}`,
        });
      } else {
        const elapsed = d.now() - openedAt;
        if (elapsed >= timeoutMs - 1000) {
          // Timed out / expired
          store.recordFeedback({
            runId: parsed.evidence[0] ?? 'learner',
            label: 'proposal_expired',
            // Nobody answered: not the user's word.
            source: 'learner',
            target: parsed.targetName,
            notes: JSON.stringify({ type: parsed.type, rationale: parsed.rationale }),
            at: d.now(),
          });

          d.recordActivity?.({
            title: 'Harness Learner · expired',
            status: 'info',
            refId,
            detail: `Proposal ${parsed.targetName} expired (unanswered)`,
          });
        } else {
          // Explicit user rejection
          store.recordFeedback({
            runId: parsed.evidence[0] ?? 'learner',
            label: 'proposal_rejected',
            source: 'user',
            target: parsed.targetName,
            notes: JSON.stringify({ type: parsed.type, rationale: parsed.rationale, deltaHash }),
            at: d.now(),
          });

          d.recordActivity?.({
            title: 'Harness Learner · rejected',
            status: 'info',
            refId,
            detail: `Proposal ${parsed.targetName} rejected by user`,
          });
        }
      }
    } catch (err) {
      this.streak++;
      this.failedToday++;
      const msg = err instanceof Error ? err.message : String(err);
      d.recordActivity?.({
        title: 'Harness Learner · error',
        status: this.failedToday === 1 ? 'failed' : 'info',
        refId,
        detail: msg.slice(0, 160),
      });
    } finally {
      this.running = false;
    }
  }
}
