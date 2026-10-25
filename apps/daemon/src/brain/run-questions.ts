// apps/daemon/src/brain/run-questions.ts
//
// `yuri_ask_user` from a CLI-brain run (Claude Code, agy) becomes a question card through the same
// path as her opencode sessions' forms: a YuriForm (id `cq_<brain>_<uuid>`, card id `yuri-form-cq_…`),
// shown by formToQuestionRequest, answered by agent_question_reply. It is her own run asking, so it
// is not rate-limited like the user's agents (ReachLimiter). The question is the agent's text:
// bounded, and only ever shown and quoted, never obeyed.

import { answersFromQuestionReply, isYuriFormId, type QuestionAnswers, type YuriForm } from './forms';
import type { BrainRun } from './runs';

export const QUESTION_TIMEOUT_MS = 5 * 60_000;
const NO_ANSWER = 'No answer from the user.';
const MAX_QUESTION = 1000;
const MAX_OPTIONS = 6;
const MAX_OPTION = 120;
const FIELD = 'answer';
/** Every CLI-brain question id starts with this; each brain adds its own letter (`cq_c_`, `cq_a_`). */
const ID_PREFIX = 'cq_';
const ENDED = 'That run has ended.';

export interface RunQuestionsOptions {
  /** This brain's id prefix (`cq_c_` Claude, `cq_a_` agy), so a card id names its owner. Default `cq_`. */
  prefix?: string;
  /** Whether the asking run is still live; an ended run's question is never shown (it would wait 5 min for nobody). */
  isLive?: (run: BrainRun) => boolean;
}

interface Pending {
  form: YuriForm;
  token: string;
  done: (answer: string) => void;
}

export class RunQuestions {
  public onForm: ((f: YuriForm) => void) | null = null;
  /** The raw form id (`cq_…`), as opencode-brain's onFormResolved reports it. */
  public onResolved: ((id: string) => void) | null = null;

  private readonly pending = new Map<string, Pending>();
  private readonly prefix: string;

  constructor(private readonly timeoutMs = QUESTION_TIMEOUT_MS, private readonly o: RunQuestionsOptions = {}) {
    this.prefix = o.prefix ?? ID_PREFIX;
    if (!this.prefix.startsWith(ID_PREFIX)) throw new Error(`a question prefix must start with ${ID_PREFIX}`);
  }

  ask(run: BrainRun, question: string, options: string[] | undefined, signal?: AbortSignal): Promise<string> {
    if (signal?.aborted) return Promise.resolve(NO_ANSWER);
    if (this.o.isLive && !this.o.isLive(run)) return Promise.resolve(ENDED);
    const label = question.trim().slice(0, MAX_QUESTION) || 'A question';
    const opts = (options ?? [])
      .filter((o): o is string => typeof o === 'string')
      .map((o) => o.trim().slice(0, MAX_OPTION))
      .filter(Boolean)
      .slice(0, MAX_OPTIONS);
    const form: YuriForm = {
      id: `${this.prefix}${crypto.randomUUID()}`,
      sessionId: run.sessionId ?? '',
      directory: run.cwd,
      title: '',
      fields: [{ name: FIELD, label, kind: opts.length ? 'choice' : 'text', ...(opts.length ? { options: opts, custom: true } : {}) }],
      askedAt: Date.now(),
    };
    return new Promise<string>((resolve) => {
      const onAbort = () => this.pending.get(form.id)?.done(NO_ANSWER);
      const timer = setTimeout(() => this.pending.get(form.id)?.done(NO_ANSWER), this.timeoutMs);
      this.pending.set(form.id, {
        form,
        token: run.token,
        done: (answer) => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
          this.pending.delete(form.id);
          try { this.onResolved?.(form.id); } catch (e) { console.error('[YURI:brain] onResolved failed:', e); }
          resolve(answer);
        },
      });
      signal?.addEventListener('abort', onAbort, { once: true });
      try { this.onForm?.(form); } catch (e) { console.error('[YURI:brain] onForm failed:', e); }
    });
  }

  /**
   * The card's answer: keyed by question text (as agent_question_reply sends it) or by the field
   * name (as the server hands every form's reply on, after answersFromQuestionReply). Accepts the raw
   * or the `yuri-form-` id. False when it is not waiting, or the answer is blank (the card stays).
   */
  reply(id: string, answers: Record<string, unknown>): boolean {
    const p = this.pending.get(this.rawId(id));
    if (!p) return false;
    const clean: QuestionAnswers = {};
    for (const [k, v] of Object.entries(answers)) {
      if (typeof v === 'string') clean[k] = v;
      else if (Array.isArray(v) && v.every((x) => typeof x === 'string')) clean[k] = v as string[];
    }
    const a = answersFromQuestionReply(p.form, clean)[FIELD] ?? clean[FIELD];
    const answer = Array.isArray(a) ? a.join(', ') : a;
    if (!answer) return false;
    p.done(answer);
    return true;
  }

  /** Waiting questions, oldest first, each with the askedAt it was first shown with. */
  list(): YuriForm[] {
    return [...this.pending.values()].map((p) => p.form);
  }

  /** By prefix, so a late answer to a closed one is still routed here (and refused), not to opencode. */
  owns(id: string): boolean {
    return this.rawId(id).startsWith(this.prefix);
  }

  /** The run ended: its questions are closed. */
  expireRun(token: string): void {
    for (const p of [...this.pending.values()]) if (p.token === token) p.done(NO_ANSWER);
  }

  private rawId(id: string): string {
    return isYuriFormId(id) ? id.slice('yuri-form-'.length) : id;
  }
}
