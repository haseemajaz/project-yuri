import { readFileSync } from 'node:fs'
import { describe, expect, test } from 'vitest'
import { answersFromQuestionReply, failedFormReply, formQuestion, formReplyBody, formSpeech, formToQuestionRequest, isYuriFormId, toYuriForm } from './forms'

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
      askedAt: expect.any(Number),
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

describe('v2 field types (schema: string | number | integer | boolean | multiselect)', () => {
  const mk = (fields: unknown[]) => toYuriForm({ type: 'form.created', data: { form: { id: 'f', sessionID: 's', fields } } })!
  test('multiselect is a multi field; booleans get Yes/No buttons', () => {
    const f = mk([
      { key: 'm', title: 'Pick', type: 'multiselect', options: [{ value: 'a', label: 'a' }, { value: 'b', label: 'b' }] },
      { key: 'b', title: 'Ok?', type: 'boolean' },
      { key: 'n', title: 'How many?', type: 'integer' },
    ])
    expect(f.fields.map((x) => x.kind)).toEqual(['multi', 'choice', 'text'])
    expect(f.fields[1].options).toEqual(['Yes', 'No'])
  })
  test('formReplyBody coerces by the declared type; an unparseable value is sent as typed', () => {
    const f = mk([
      { key: 'n', title: 'N', type: 'number' },
      { key: 'i', title: 'I', type: 'integer' },
      { key: 'b', title: 'B', type: 'boolean' },
      { key: 'c', title: 'C', type: 'boolean' },
      { key: 's', title: 'S', type: 'string' },
      { key: 'x', title: 'X', type: 'number' },
    ])
    expect(formReplyBody(f, { n: ' 2.5 ', i: '3', b: 'Yes', c: 'false', s: '42', x: 'lots' }))
      .toEqual({ answer: { n: 2.5, i: 3, b: true, c: false, s: '42', x: 'lots' } })
  })
})

describe('custom free text ("Other…")', () => {
  const f = () => toYuriForm(raw('form-created'))!
  test('the card is told custom text is allowed', () => {
    expect(formToQuestionRequest(f()).questions[0]).toMatchObject({ options: ['Red', 'Blue'], custom: true })
    const plain = toYuriForm({ type: 'form.created', data: { form: { id: 'f', sessionID: 's', fields: [{ key: 'a', title: 'A', type: 'string', options: [{ value: 'x' }] }] } } })!
    expect(formToQuestionRequest(plain).questions[0]).not.toHaveProperty('custom')
  })
  test('a typed answer goes through as the field value', () => {
    const form = f()
    const key = formToQuestionRequest(form).questions[0].question
    expect(formReplyBody(form, answersFromQuestionReply(form, { [key]: 'Green' }))).toEqual({ answer: { q0: 'Green' } })
  })
})

describe('askedAt is kept from when the form was first seen (T8.b)', () => {
  test('a snapshot reuses it; an explicit askedAt still wins', () => {
    const form = toYuriForm(raw('form-created'))!
    const first = formToQuestionRequest(form).askedAt
    expect(formToQuestionRequest(form).askedAt).toBe(first)
    expect(formToQuestionRequest(form, 9).askedAt).toBe(9)
  })
})

describe('multi picks sent as an array (T8.c)', () => {
  test('an array is taken as the picks, so ambiguous labels are not re-split', () => {
    const f = toYuriForm({ type: 'form.created', data: { form: { id: 'f', sessionID: 's', fields: [
      { key: 'm', title: 'Pick', type: 'multiselect', options: [{ value: 'Red' }, { value: 'light' }, { value: 'Red, light' }] },
    ] } } })!
    const key = formToQuestionRequest(f).questions[0].question
    expect(formReplyBody(f, answersFromQuestionReply(f, { [key]: ['Red, light'] }))).toEqual({ answer: { m: ['Red, light'] } })
    expect(formReplyBody(f, answersFromQuestionReply(f, { [key]: ['Red', 'light', ' '] }))).toEqual({ answer: { m: ['Red', 'light'] } })
    // The string fallback still works (first whole-label match).
    expect(formReplyBody(f, answersFromQuestionReply(f, { [key]: 'Red, light' }))).toEqual({ answer: { m: ['Red', 'light'] } })
    expect(answersFromQuestionReply(f, { [key]: [] })).toEqual({})
  })
  test('an array for a single field is joined', () => {
    const f = toYuriForm(raw('form-created'))!
    const key = formToQuestionRequest(f).questions[0].question
    expect(answersFromQuestionReply(f, { [key]: ['Blue'] })).toEqual({ q0: 'Blue' })
  })
})

describe('failedFormReply (the reply did not land, T8.a)', () => {
  test('reports once, and re-sends a still-pending card with a fresh askedAt it keeps', () => {
    const form = toYuriForm(raw('form-created'))!
    const r = failedFormReply(form, { reported: false, pending: true, now: 5000 })
    expect(r.report).toBe(true)
    expect(r.resend).toMatchObject({ id: `yuri-form-${form.id}`, askedAt: 5000 })
    // A later snapshot shows the same copy, so it does not remount again.
    expect(formToQuestionRequest(form).askedAt).toBe(5000)
    expect(failedFormReply(form, { reported: true, pending: true, now: 6000 }).report).toBe(false)
  })
  test('a form no longer pending is not re-sent', () => {
    const form = toYuriForm(raw('form-created'))!
    expect(failedFormReply(form, { reported: false, pending: false, now: 1 })).toEqual({ report: true })
  })
})
