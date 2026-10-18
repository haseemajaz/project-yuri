import { describe, it, expect } from 'vitest'
import { describeAction, SUMMARY_KEYS, summaryKeys } from './summary.js'

describe('describeAction', () => {
  it('formats the example', () => {
    expect(describeAction('Slack', 'post_message', { channel: '#eng', text: 'hi' })).toBe(
      'Slack: post_message — channel #eng, text "hi"',
    )
  })
  it('picks listed keys in order, max 3', () => {
    const s = describeAction('Gmail', 'send', {
      body: 'b', subject: 's', to: 'a@b.c', cc: 'd@e.f', unrelated: 'x',
    })
    expect(s).toBe('Gmail: send — to a@b.c, cc d@e.f, subject "s"')
  })
  it('truncates values to 60 chars with an ellipsis', () => {
    const s = describeAction('X', 't', { text: 'a'.repeat(100) })
    expect(s).toContain('a'.repeat(59) + '…')
    expect(s).not.toContain('a'.repeat(61))
  })
  it('caps the total at 160 chars', () => {
    const long = 'z'.repeat(100)
    const s = describeAction('Connector', 'tool', { to: long, cc: long, channel: long })
    expect(s.length).toBeLessThanOrEqual(160)
  })
  it('lists recipient-ish keys first, in the documented order', () => {
    expect(SUMMARY_KEYS).toEqual([
      'to', 'cc', 'channel', 'channel_id', 'recipient', 'user', 'email', 'subject', 'title', 'repo', 'owner',
      'calendar', 'summary', 'start', 'message', 'text', 'body',
    ])
  })
  it('shows channel_id, user, email and message', () => {
    expect(describeAction('Slack', 'slack_send_message', { channel_id: 'C123', message: 'hi there' })).toBe(
      'Slack: slack_send_message — channel_id C123, message "hi there"',
    )
    expect(describeAction('X', 'invite', { user: 'U1', email: 'a@b.c' })).toBe('X: invite — user U1, email a@b.c')
  })
  it('drops credential-looking keys from the list at definition time', () => {
    expect(summaryKeys(['to', 'access_token', 'clientSecret', 'password', 'authorization', 'subject'])).toEqual(['to', 'subject'])
    for (const k of SUMMARY_KEYS) expect(k).not.toMatch(/token|secret|password|auth/i)
  })
  it('never includes secret-looking keys', () => {
    const s = describeAction('X', 't', { title: 'hello', token: 'abc', auth: 'zzz' })
    expect(s).not.toMatch(/abc|zzz|token|auth/)
    expect(s).toContain('hello')
  })
})
