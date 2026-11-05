// yuri_self_edit: Yuri managing her own ~/.yuri/playbook.md, section by section. Appending
// a section that does not exist is hers to do (versioned, undoable from Settings); rewriting
// one that exists asks the user with a `self_change` card showing before and after. Never a
// whole-file rewrite (ACE's "context collapse": repeated rewrites erode detail), and never
// any other file — identity, policy, people and the vault are the user's. Pure except for
// the injected deps.
import type { ApprovalNeed } from '../approvals';
import { LESSON_TEXT_CAP, type LessonStore } from '@yuri/memory-engine';

const SECTION_MAX = 80;
const CONTENT_MAX = 2_000;
const PREVIEW_MAX = 800;
/** The whole playbook rides in every voice prompt: it may not grow without bound. */
export const PLAYBOOK_MAX_CHARS = 8_000;
const TOO_LONG = `The playbook would be too long (over ${PLAYBOOK_MAX_CHARS} characters). Tighten or rewrite a section instead of adding one.`;
/** A top- or second-level heading inside the content would smuggle in a section of its own. */
const SMUGGLED_HEADING = /^\s*#{1,2}\s/m;
const HEADING = /^##\s+(.+?)\s*$/;

export type SelfEditPlan =
  | { kind: 'append'; next: string }
  | { kind: 'rewrite'; next: string; before: string; after: string }
  | { kind: 'unchanged' }
  | { error: string };

export function planSelfEdit(current: string, sectionRaw: string, contentRaw: string): SelfEditPlan {
  const section = sectionRaw.trim();
  const content = contentRaw.trim();
  if (!section || section.length > SECTION_MAX || /[\r\n]/.test(section)) return { error: `"section" must be one line of 1–${SECTION_MAX} characters.` };
  if (!content || content.length > CONTENT_MAX) return { error: `"content" must be 1–${CONTENT_MAX} characters.` };
  if (SMUGGLED_HEADING.test(content)) return { error: 'The content may not contain # or ## headings; it is the body of one section.' };

  const lines = current.split('\n');
  const at = lines.findIndex((l) => HEADING.exec(l)?.[1]?.toLowerCase() === section.toLowerCase());
  if (at === -1) {
    const block = `## ${section}\n${content}\n`;
    const next = !current.trim() ? block : `${current}${current.endsWith('\n') ? '' : '\n'}\n${block}`;
    if (next.length > PLAYBOOK_MAX_CHARS) return { error: TOO_LONG };
    return { kind: 'append', next };
  }
  let end = lines.findIndex((l, i) => i > at && HEADING.test(l));
  if (end === -1) end = lines.length;
  const before = lines.slice(at + 1, end).join('\n').trim();
  if (before === content) return { kind: 'unchanged' };
  const next = [...lines.slice(0, at + 1), ...content.split('\n'), '', ...lines.slice(end)].join('\n');
  const rewritten = end === lines.length ? next.replace(/\n*$/, '\n') : next;
  if (rewritten.length > PLAYBOOK_MAX_CHARS) return { error: TOO_LONG };
  return { kind: 'rewrite', next: rewritten, before, after: content };
}

export interface SelfEditDeps {
  read(): string;
  write(text: string): void;
  versions: {
    add(v: { ts: number; section: string; kind: 'append' | 'rewrite'; before: string; after: string }): number;
    get(id: number): { before: string; after: string; revertedAt?: number } | undefined;
    markReverted(id: number, ts: number): void;
  };
  /** A deliberate-yes card; true only for an on-screen yes. */
  ask(need: ApprovalNeed): Promise<boolean>;
  now(): number;
  /** The playbook changed (refresh the "Changed by Yuri" list). */
  onChange?(): void;
}

const ONLY_PLAYBOOK = 'I can only edit my playbook (playbook.md). Identity, policy, people and the memory vault are not mine to change.';
const cap = (s: string) => (s.length > PREVIEW_MAX ? `${s.slice(0, PREVIEW_MAX)}…` : s);

/** The answer is for the model: a plain sentence either way, never a throw. */
export async function applySelfEdit(args: { file: string; section: string; content: string }, d: SelfEditDeps): Promise<string> {
  if (!['playbook', 'playbook.md'].includes(args.file.trim().toLowerCase())) return ONLY_PLAYBOOK;
  const current = d.read();
  const plan = planSelfEdit(current, args.section, args.content);
  if ('error' in plan) return plan.error;
  if (plan.kind === 'unchanged') return 'Nothing to change: that section already says this.';
  const section = args.section.trim();
  if (plan.kind === 'rewrite') {
    const yes = await d.ask({
      kind: 'self_change',
      action: `wants to rewrite the "${section}" section of her playbook`,
      target: `Section "${section}"\n— now —\n${cap(plan.before)}\n— would become —\n${cap(plan.after)}`,
      once: true,
      canAlways: false,
    });
    if (!yes) return 'The user said no, so nothing changed.';
    // A change that landed while the card waited would be overwritten: start again instead.
    if (d.read() !== current) return 'The playbook changed while the user was asked; nothing was written. Try again.';
  }
  d.write(plan.next);
  d.versions.add({ ts: d.now(), section, kind: plan.kind, before: current, after: plan.next });
  d.onChange?.();
  return plan.kind === 'append'
    ? `Added the "${section}" section to my playbook. The user can undo it in Settings.`
    : `Rewrote the "${section}" section of my playbook.`;
}

/** The weekly consolidator's offer of a NEW section for a lesson that keeps proving useful.
 *  Nobody in a conversation asked for it, so it always asks — and it never rewrites. */
export async function proposeSection(section: string, content: string, d: SelfEditDeps): Promise<string> {
  const current = d.read();
  const plan = planSelfEdit(current, section, content);
  if ('error' in plan) return `Playbook offer dropped: ${plan.error}`;
  if (plan.kind !== 'append') return `Playbook offer dropped: a "${section.trim()}" section is already there.`;
  const yes = await d.ask({
    kind: 'self_change',
    action: `wants to add a "${section.trim()}" section to her playbook, from a lesson that kept helping`,
    target: `New section "${section.trim()}"\n${cap(content.trim())}`,
    once: true,
    canAlways: false,
  });
  if (!yes) return 'Playbook offer declined.';
  if (d.read() !== current) return 'Playbook offer dropped: the playbook changed while the user was asked.';
  d.write(plan.next);
  d.versions.add({ ts: d.now(), section: section.trim(), kind: 'append', before: current, after: plan.next });
  d.onChange?.();
  return `Added the "${section.trim()}" section to her playbook.`;
}

export function undoPlaybookChange(id: number, d: Pick<SelfEditDeps, 'read' | 'write' | 'versions' | 'now' | 'onChange'>): { ok: true } | { ok: false; error: string } {
  const v = d.versions.get(id);
  if (!v) return { ok: false, error: 'There is no such change.' };
  if (v.revertedAt !== undefined) return { ok: false, error: 'That change was already undone.' };
  if (d.read() !== v.after) return { ok: false, error: 'The playbook changed since; undo the later change first.' };
  d.write(v.before);
  d.versions.markReverted(id, d.now());
  d.onChange?.();
  return { ok: true };
}

/** yuri_learn: a lesson she noted herself. Recorded as source 'yuri' so the user's list never
 *  shows it as something they said. */
export function learnLesson(lessons: Pick<LessonStore, 'record'>, text: string, now: number): string {
  const lesson = text.replace(/\s+/g, ' ').trim().slice(0, LESSON_TEXT_CAP);
  if (!lesson) return 'Nothing to learn: the text was empty.';
  lessons.record({ text: lesson, source: 'yuri', ts: now });
  return 'Learned. It is in your notes from now on, and the user can see or delete it in Settings.';
}
