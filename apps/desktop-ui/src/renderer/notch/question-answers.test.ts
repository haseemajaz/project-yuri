import { describe, expect, it } from 'vitest'
import { questionAnswers, questionReplyAnswers } from './question-answers'

const single = { question: 'Color?', options: ['Red', 'Blue'], multiSelect: false, custom: true }
const multi = { question: 'Tags?', options: ['Red', 'light', 'Red, light'], multiSelect: true, custom: true }
const text = { question: 'Name?', options: [], multiSelect: false }

describe('questionAnswers', () => {
  it('a single pick, or the typed Other text instead of it', () => {
    expect(questionAnswers([single], { 'Color?': ['Red'] }, {})).toEqual({ answers: { 'Color?': 'Red' }, picks: {}, complete: true })
    expect(questionAnswers([single], { 'Color?': ['Red'] }, { 'Color?': ' Green ' }).answers).toEqual({ 'Color?': 'Green' })
  })
  it('multi picks keep whole labels in picks, with the Other text appended', () => {
    const r = questionAnswers([multi], { 'Tags?': ['Red, light'] }, { 'Tags?': 'teal' })
    expect(r.picks).toEqual({ 'Tags?': ['Red, light', 'teal'] })
    expect(r.answers).toEqual({ 'Tags?': 'Red, light, teal' })
  })
  it('incomplete until every question has an answer; Other is ignored where custom is off', () => {
    expect(questionAnswers([single, text], { 'Color?': ['Red'] }, {}).complete).toBe(false)
    expect(questionAnswers([text], { 'Name?': ['  '] }, {}).complete).toBe(false)
    expect(questionAnswers([{ ...single, custom: false }], {}, { 'Color?': 'Green' }).complete).toBe(false)
    expect(questionAnswers([], {}, {}).complete).toBe(false)
  })
})

describe('questionReplyAnswers (the agent_question_reply body)', () => {
  it("Yuri's own forms get the multi picks as arrays", () => {
    expect(questionReplyAnswers('yuri-form-frm_1', { 'Tags?': 'Red, light' }, { 'Tags?': ['Red, light'] })).toEqual({ 'Tags?': ['Red, light'] })
  })
  it("the user's agents keep one string per question", () => {
    expect(questionReplyAnswers('aw-1', { 'Tags?': 'Red, light' }, { 'Tags?': ['Red, light'] })).toEqual({ 'Tags?': 'Red, light' })
    expect(questionReplyAnswers('yuri-form-x', { a: 'b' })).toEqual({ a: 'b' })
  })
})
