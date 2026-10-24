import { describe, it, expect } from 'vitest'
import { daemonSocketUrl, enqueue, linkRetryDelayMs, linkStateAfterFailure, voiceAfterLinkDrop } from './link'

describe('daemonSocketUrl', () => {
  it('carries the token the daemon checks, alongside any other parameters', () => {
    expect(daemonSocketUrl(9600, 'abc')).toBe('ws://localhost:9600/?token=abc')
    const u = new URL(daemonSocketUrl(9700, 'a+b/c', { mode: 'wake', enabled: 'true' }))
    expect(u.port).toBe('9700')
    expect(u.searchParams.get('mode')).toBe('wake')
    expect(u.searchParams.get('enabled')).toBe('true')
    expect(u.searchParams.get('token')).toBe('a+b/c')
  })
})

describe('linkRetryDelayMs', () => {
  it('retries quickly at first — the daemon is usually just starting up', () => {
    expect(linkRetryDelayMs(0)).toBe(500)
    expect(linkRetryDelayMs(1)).toBe(1000)
    expect(linkRetryDelayMs(2)).toBe(2000)
  })

  it('backs off exponentially but never waits more than 10s', () => {
    expect(linkRetryDelayMs(4)).toBe(8000)
    expect(linkRetryDelayMs(5)).toBe(10_000)
    expect(linkRetryDelayMs(50)).toBe(10_000)
  })

  it('treats a bad attempt count as the first attempt', () => {
    expect(linkRetryDelayMs(-1)).toBe(500)
    expect(linkRetryDelayMs(Number.NaN)).toBe(500)
  })
})

describe('enqueue (the link outbox)', () => {
  it('keeps messages in order', () => {
    expect(enqueue(['a'], 'b')).toEqual(['a', 'b'])
  })

  it('drops the OLDEST once the cap is reached, so a long outage cannot grow it forever', () => {
    expect(enqueue(['a', 'b', 'c'], 'd', 3)).toEqual(['b', 'c', 'd'])
    expect(enqueue([], 'x', 3)).toEqual(['x'])
  })

  it('defaults to a cap of 100', () => {
    const full = Array.from({ length: 100 }, (_, i) => String(i))
    const next = enqueue(full, 'new')
    expect(next).toHaveLength(100)
    expect(next[0]).toBe('1')
    expect(next[99]).toBe('new')
  })
})

describe('linkStateAfterFailure', () => {
  it('stays "connecting" through the first quick retries — the daemon is usually still starting', () => {
    expect(linkStateAfterFailure(1, 0)).toBe('connecting')
    expect(linkStateAfterFailure(2, 1500)).toBe('connecting')
  })

  it('reports "down" after 3 failures in a row', () => {
    expect(linkStateAfterFailure(3, 1500)).toBe('down')
  })

  it('reports "down" once failures have lasted 5s, however few', () => {
    expect(linkStateAfterFailure(1, 5000)).toBe('down')
  })
})

describe('voiceAfterLinkDrop', () => {
  it('reports a loss when voice was actually up on the dropped link', () => {
    expect(voiceAfterLinkDrop({ wanted: true, begun: true, link: 'connecting' })).toBe('lost')
    expect(voiceAfterLinkDrop({ wanted: true, begun: true, link: 'down' })).toBe('lost')
  })

  it('keeps a Connect pressed while the daemon is still starting, through the normal backoff', () => {
    expect(voiceAfterLinkDrop({ wanted: true, begun: false, link: 'connecting' })).toBe('keep')
  })

  it('gives up on that Connect once the link is reported down', () => {
    expect(voiceAfterLinkDrop({ wanted: true, begun: false, link: 'down' })).toBe('unreachable')
  })

  it('has nothing to do when voice is off', () => {
    expect(voiceAfterLinkDrop({ wanted: false, begun: false, link: 'down' })).toBe('keep')
  })
})
