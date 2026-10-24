import type { RequestQuestion } from '@yuri/agent-watch'

/** A question as the daemon sends it; `custom` (Yuri's own forms) allows an "Other…" answer beside the options. */
export type CardQuestion = RequestQuestion

/** The card asks for free text in an "Other…" field: options plus custom, never a plain text question. */
export const hasOther = (q: CardQuestion): boolean => !!q.custom && q.options.length > 0

/**
 * What a question card would send. `answers` is one string per question (", "-joined picks: the
 * contract every agent reads); `picks` keeps a multi-select's whole labels (and the typed Other text)
 * as a list, so a label that itself contains ", " is never split wrongly. For a single choice, typed
 * Other text replaces the pick.
 */
export function questionAnswers(questions: CardQuestion[], picked: Record<string, string[]>, other: Record<string, string>): {
  answers: Record<string, string>
  picks: Record<string, string[]>
  complete: boolean
} {
  const answers: Record<string, string> = {}
  const picks: Record<string, string[]> = {}
  for (const q of questions) {
    const typed = hasOther(q) ? (other[q.question] ?? '').trim() : ''
    const chosen = (picked[q.question] ?? []).map((l) => l.trim()).filter(Boolean)
    const all = q.multiSelect ? [...chosen, ...(typed ? [typed] : [])] : typed ? [typed] : chosen.slice(0, 1)
    if (!all.length) continue
    answers[q.question] = all.join(', ')
    if (q.multiSelect) picks[q.question] = all
  }
  return { answers, picks, complete: questions.length > 0 && questions.every((q) => q.question in answers) }
}

/** The `answers` of agent_question_reply: Yuri's own forms take a multi pick as an array; every other asker one string. */
export function questionReplyAnswers(requestId: string, answers: Record<string, string>, picks?: Record<string, string[]>): Record<string, string | string[]> {
  return requestId.startsWith('yuri-form-') && picks ? { ...answers, ...picks } : answers
}
