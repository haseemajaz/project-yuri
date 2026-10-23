// apps/daemon/src/brain/forms.ts
//
// opencode v2 "forms" (the question tool). Pure parsing + reply shaping; spike S5.

export interface YuriForm {
  id: string
  sessionId: string
  directory: string
  title: string
  fields: Array<{
    name: string
    /** The question itself (v2 `description`, else `title`). */
    label: string
    /** Short heading (v2 `title`), only when a separate question text exists. */
    header?: string
    kind: 'text' | 'choice' | 'multi'
    options?: string[]
    /** Free text allowed alongside the options. */
    custom?: boolean
  }>
}

export const isYuriFormId = (id: string): boolean => id.startsWith('yuri-form-')

export function toYuriForm(evt: any): YuriForm | null {
  if (evt?.type !== 'form.created') return null;
  const f = evt.data?.form;
  if (typeof f?.id !== 'string' || typeof f.sessionID !== 'string' || !Array.isArray(f.fields)) return null;
  const fields: YuriForm['fields'] = [];
  for (const x of f.fields) {
    if (typeof x?.key !== 'string') continue;
    const options = Array.isArray(x.options)
      ? x.options.map((o: any) => (typeof o === 'string' ? o : o?.value)).filter((o: unknown): o is string => typeof o === 'string')
      : [];
    const multi = x.type === 'array';
    const desc = typeof x.description === 'string' && x.description ? x.description : undefined;
    const title = typeof x.title === 'string' && x.title ? x.title : undefined;
    fields.push({
      name: x.key,
      label: desc ?? title ?? x.key,
      ...(desc && title ? { header: title } : {}),
      kind: multi ? 'multi' : options.length ? 'choice' : 'text',
      ...(options.length ? { options } : {}),
      ...(typeof x.custom === 'boolean' ? { custom: x.custom } : {}),
    });
  }
  return {
    id: f.id,
    sessionId: f.sessionID,
    directory: typeof evt.location?.directory === 'string' ? evt.location.directory : '',
    title: typeof f.title === 'string' ? f.title : '',
    fields,
  };
}

/** Body for POST /api/session/{sid}/form/{fid}/reply: answers keyed by field key. */
export function formReplyBody(form: YuriForm, answers: Record<string, string | string[]>): unknown {
  const answer: Record<string, string | string[]> = {};
  for (const f of form.fields) {
    const v = answers[f.name];
    if (v === undefined) continue;
    answer[f.name] = f.kind === 'multi' ? (Array.isArray(v) ? v : [v]) : Array.isArray(v) ? v.join(', ') : v;
  }
  return { answer };
}

const QUOTE_MAX = 120;

/** One bounded line: a session or form title is untrusted text that reaches the Live model as a system note. */
const quoted = (s: string): string =>
  s.replace(/\[\s*system\s*\]/gi, '(system)').replace(/["`]/g, "'").replace(/\s+/g, ' ').trim().slice(0, QUOTE_MAX);

/** One question text per field, unique within the form: the card keys its answers by question text. */
export function questionKeys(f: YuriForm): string[] {
  const used = new Set<string>();
  return f.fields.map((x) => {
    let key = x.label;
    for (let n = 2; used.has(key); n++) key = `${x.label} (${n})`;
    used.add(key);
    return key;
  });
}

/**
 * The `agent_question` request the renderer's question card renders (the agent-watch WatchedRequestUI
 * shape): one question per field, options as buttons, id `yuri-form-<formID>` (the stored id is the raw
 * `frm_…`). A free-text field gets no options (the card shows an input).
 */
export function formToQuestionRequest(f: YuriForm, askedAt: number = Date.now()) {
  const keys = questionKeys(f);
  return {
    id: `yuri-form-${f.id}`,
    agent: 'opencode' as const,
    who: 'Yuri' as const,
    sessionId: f.sessionId,
    ...(f.directory ? { cwd: f.directory } : {}),
    kind: 'question' as const,
    title: f.title || f.fields[0]?.label || 'A question',
    canAnswer: true,
    canAlways: false,
    questions: f.fields.map((x, i) => ({
      question: keys[i],
      ...(x.header ? { header: x.header } : {}),
      options: x.options ?? [],
      multiSelect: x.kind === 'multi',
    })),
    askedAt,
  };
}

/** Split a ", "-joined multi pick back into whole option labels (an option may contain commas). */
function splitPicks(v: string, options: string[]): string[] {
  const walk = (rest: string): string[] | null => {
    if (rest === '') return [];
    for (const o of options) {
      if (rest === o) return [o];
      if (rest.startsWith(`${o}, `)) {
        const tail = walk(rest.slice(o.length + 2));
        if (tail) return [o, ...tail];
      }
    }
    return null;
  };
  return walk(v) ?? [v];
}

/** The card keys answers by (unique) question text; opencode wants them by field name. Blank and unknown keys are dropped. */
export function answersFromQuestionReply(form: YuriForm, answers: Record<string, string>): Record<string, string | string[]> {
  const keys = questionKeys(form);
  const out: Record<string, string | string[]> = {};
  form.fields.forEach((f, i) => {
    const raw = answers[keys[i]];
    const v = typeof raw === 'string' ? raw.trim() : '';
    if (!v) return;
    out[f.name] = f.kind === 'multi' ? splitPicks(v, f.options ?? []) : v;
  });
  return out;
}

/**
 * What to say the form asks. v2 titles every form with the generic "Questions", so the first
 * field's question is what tells the user anything; the title is only the fallback.
 */
export function formQuestion(f: Pick<YuriForm, 'title' | 'fields'>): string {
  return f.fields.find((x) => x.label.trim())?.label || f.title
}

/** The note handed to the Live session through the speech gate (queued until her turn ends). */
export function formSpeech(sessionTitle: string, formTitle: string): string {
  return `[System] Your work on "${quoted(sessionTitle) || 'a task'}" needs an answer from the user: "${quoted(formTitle) || 'a question'}". Details are on screen. ` +
    'Tell the user in ONE short sentence that it needs them. Do not answer it yourself.';
}
