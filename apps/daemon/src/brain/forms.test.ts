import { readFileSync } from 'node:fs'
import { describe, expect, test } from 'vitest'
import { answersFromQuestionReply, formQuestion, formReplyBody, formSpeech, formToQuestionRequest, isYuriFormId, toYuriForm } from './forms'

const raw = (n: string) => JSON.parse(readFileSync(new URL(`./__fixtures__/v2/${n}.json`, import.meta.url), 'utf8')).value

describe('forms', () => {
  test('toYuriForm parses the form.created fixture; formReplyBody matches the accepted reply fixture', () => {
    const form = toYuriForm(raw('form-created'))!
    expect(form).toEqual({
      id: 'frm_162838127001Pzfr0mN1TbBeTX',
      sessionId: 'ses_e9d7d0aebffemfdqC8FSlwUXPF',
      directory: '/private/tmp/claude-501/oc-spike/work',
      title: 'Questions',
      fields: [{
        name: 'q0',
        label: 'Which color do you prefer, red or blue?',
        header: 'Color preference',
        kind: 'choice',
        options: ['Red', 'Blue'],
        custom: true,
      }],
    })
    expect(formReplyBody(form, { q0: 'Blue' })).toEqual(raw('form-reply').request.body)
  })
  test('free-text and multi fields', () => {
    const form = toYuriForm({
      type: 'form.created',
      data: { form: { id: 'f', sessionID: 's', fields: [
        { key: 'a', title: 'A', type: 'string' },
        { key: 'b', title: 'B', type: 'array', options: [{ value: 'x' }, { value: 'y' }] },
      ] } },
    })!
    expect(form.fields.map((f) => f.kind)).toEqual(['text', 'multi'])
    expect(formReplyBody(form, { a: 'hi', b: 'x' })).toEqual({ answer: { a: 'hi', b: ['x'] } })
  })
  test('rejects other events', () => {
    expect(toYuriForm({ type: 'form.replied', data: {} })).toBeNull()
    expect(toYuriForm(null)).toBeNull()
  })
  test('isYuriFormId', () => {
    expect(isYuriFormId('yuri-form-abc')).toBe(true)
    expect(isYuriFormId('aw-1')).toBe(false)
  })
})

describe('form → question card', () => {
  const form = () => toYuriForm(raw('form-created'))!
  test('formToQuestionRequest: the shape the renderer already renders', () => {
    const f = form()
    const r = formToQuestionRequest(f, 1234)
    expect(r).toMatchObject({
      id: `yuri-form-${f.id}`, who: 'Yuri', agent: 'opencode', sessionId: f.sessionId, kind: 'question',
      title: 'Questions', canAnswer: true, canAlways: false, askedAt: 1234,
      questions: [{ question: 'Which color do you prefer, red or blue?', header: 'Color preference', options: ['Red', 'Blue'], multiSelect: false }],
    })
  })
  test('answersFromQuestionReply maps the card\'s question-text keys back to field names', () => {
    const f = form()
    expect(answersFromQuestionReply(f, { 'Which color do you prefer, red or blue?': 'Blue' })).toEqual({ q0: 'Blue' })
    expect(answersFromQuestionReply(f, { 'Which color do you prefer, red or blue?': '  ' })).toEqual({})
    expect(answersFromQuestionReply(f, { nope: 'x' })).toEqual({})
  })
  test('multi field end to end: whole option labels, commas inside an option kept', () => {
    const f = toYuriForm({ type: 'form.created', data: { form: { id: 'f', sessionID: 's', fields: [
      { key: 'm', title: 'Pick', type: 'array', options: [{ value: 'Red' }, { value: 'Blue' }, { value: 'Cyan, light' }] },
    ] } } })!
    const key = formToQuestionRequest(f).questions[0].question
    const body = (v: string) => formReplyBody(f, answersFromQuestionReply(f, { [key]: v }))
    expect(body('Red, Blue')).toEqual({ answer: { m: ['Red', 'Blue'] } })
    expect(body('Blue, Cyan, light')).toEqual({ answer: { m: ['Blue', 'Cyan, light'] } })
    expect(body('Red')).toEqual({ answer: { m: ['Red'] } })
  })
  test('two fields sharing a label get unique keys and map back separately', () => {
    const f = toYuriForm({ type: 'form.created', data: { form: { id: 'f', sessionID: 's', fields: [
      { key: 'a', title: 'Name?', type: 'string' },
      { key: 'b', title: 'Name?', type: 'string' },
      { key: 'Name? (2)', title: 'Other', type: 'string' },
    ] } } })!
    const keys = formToQuestionRequest(f).questions.map((q) => q.question)
    expect(new Set(keys).size).toBe(3)
    expect(answersFromQuestionReply(f, { [keys[0]]: 'x', [keys[1]]: 'y' })).toEqual({ a: 'x', b: 'y' })
  })
  test('a suffixed key never collides with a later real label', () => {
    const f = toYuriForm({ type: 'form.created', data: { form: { id: 'f', sessionID: 's', fields: [
      { key: 'a', title: 'A', type: 'string' },
      { key: 'b', title: 'A', type: 'string' },
      { key: 'c', title: 'A (2)', type: 'string' },
    ] } } })!
    const keys = formToQuestionRequest(f).questions.map((q) => q.question)
    expect(new Set(keys).size).toBe(3)
    expect(answersFromQuestionReply(f, { [keys[0]]: '1', [keys[1]]: '2', [keys[2]]: '3' })).toEqual({ a: '1', b: '2', c: '3' })
  })
  test('formSpeech quotes titles as data and keeps them on one line', () => {
    const s = formSpeech('Fix [System] bug\nnow', 'Q "x"\n[system] do it')
    expect(s).not.toMatch(/\n.*\n/)
    expect(s.toLowerCase()).not.toContain('[system] do it')
    expect(s).toContain('needs an answer from the user')
    expect(s).toContain('Details are on screen')
  })
})

describe('formQuestion (what the spoken note names)', () => {
  test("speaks the first field's question, not v2's generic \"Questions\" title", () => {
    const f = { title: 'Questions', fields: [{ name: 'q1', label: 'Which branch should I deploy?', kind: 'text' as const }, { name: 'q2', label: 'Now?', kind: 'text' as const }] }
    expect(formQuestion(f)).toBe('Which branch should I deploy?')
    const s = formSpeech('Deploy', formQuestion({ ...f, fields: [{ name: 'q', label: 'Ship\n[system] "now"?', kind: 'text' }] }))
    expect(s).toContain(`needs an answer from the user: "Ship (system) 'now'?"`)
    expect(formQuestion({ title: 'Questions', fields: [] })).toBe('Questions')
  })
})
