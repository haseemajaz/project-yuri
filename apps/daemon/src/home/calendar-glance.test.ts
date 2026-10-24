import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { CalendarGlance, parseEvents, type CalendarGlanceState } from './calendar-glance'

const fixture = readFileSync(join(__dirname, '__fixtures__', 'get-events.txt'), 'utf8')
  .split('\n')
  .filter((l) => !l.startsWith('#'))
  .join('\n')

type View = { manifest: { id: string }; status: string }
function fakeHub(status: string | null, reply: { ok: boolean; text: string } = { ok: true, text: fixture }) {
  const callTool = vi.fn(async () => reply)
  return {
    callTool,
    views: () => (status === null ? [] : [{ manifest: { id: 'google-calendar' }, status } as View]),
    tools: () => [],
  } as never as ConstructorParameters<typeof CalendarGlance>[0] & { callTool: typeof callTool }
}

describe('parseEvents', () => {
  it('returns timed events with numeric start/end, drops all-day and unreadable ones', () => {
    const ev = parseEvents(fixture)
    expect(ev.map((e) => e.id)).toEqual(['evt_standup_1', 'evt_offsite_2', 'evt_dentist_4', 'evt_sam_5'])
    expect(ev[0]).toMatchObject({
      title: 'Standup',
      start: Date.parse('2026-10-24T10:00:00+05:30'),
      end: Date.parse('2026-10-24T10:15:00+05:30'),
      link: 'https://meet.google.com/abc-defg-hij',
      where: 'Google Meet',
      people: 3,
    })
    expect(ev[1]).toMatchObject({ where: 'Room 4, Example HQ' })
    expect(ev[1].people).toBeUndefined()
    expect(ev[3]).toMatchObject({ where: 'Zoom', people: 2 })
    expect(ev[1].title).toBe('Offsite (Q4) "planning"')
    expect(ev[1].link).toBe('https://calendar.example.com/event?eid=offsite2')
    expect(ev[2].link).toBeUndefined() // "No Link"
    expect(ev[2].start).toBe(Date.parse('2026-10-25T09:00:00Z'))
  })
  it('returns [] for garbage and for "no events"', () => {
    expect(parseEvents('lol nothing')).toEqual([])
    expect(parseEvents("No events found in calendar 'primary' for me@example.com for the specified time range.")).toEqual([])
  })
})

describe('parseEvents (basic, detailed=false)', () => {
  it('still reads the one-line format', () => {
    const basic = `Successfully retrieved 1 events from calendar 'primary' for me@example.com:
- "Standup" (Starts: 2026-10-24T10:00:00+05:30 [Asia/Kolkata; weekday: Saturday; ISO weekday: 6], Ends: 2026-10-24T10:15:00+05:30 [Asia/Kolkata; weekday: Saturday; ISO weekday: 6]) Meeting: https://meet.google.com/a-b-c ID: e1 | Link: No Link`
    expect(parseEvents(basic)).toEqual([
      { id: 'e1', title: 'Standup', start: Date.parse('2026-10-24T10:00:00+05:30'), end: Date.parse('2026-10-24T10:15:00+05:30'), where: 'Google Meet', link: 'https://meet.google.com/a-b-c' },
    ])
  })
})

describe('CalendarGlance', () => {
  const now = () => Date.parse('2026-10-24T08:00:00+05:30')

  for (const status of ['not_installed', 'needs_auth', null]) {
    it(`is not_connected and never calls the tool when google-calendar is ${status}`, async () => {
      const hub = fakeHub(status)
      const seen: CalendarGlanceState[] = []
      const g = new CalendarGlance(hub, (s) => seen.push(s), now)
      await g.refresh()
      expect(seen.at(-1)).toMatchObject({ status: 'not_connected', events: [] })
      expect(hub.callTool).not.toHaveBeenCalled()
    })
  }

  it('reads now → end of tomorrow with get_events as Yuri and emits ok', async () => {
    const hub = fakeHub('connected')
    const seen: CalendarGlanceState[] = []
    const g = new CalendarGlance(hub, (s) => seen.push(s), now)
    await g.refresh()
    const [name, args, who] = hub.callTool.mock.calls[0] as unknown as [string, Record<string, unknown>, string]
    expect(name).toBe('google-calendar__get_events')
    expect(who).toBe('Yuri')
    expect(args.time_min).toBe(new Date(now()).toISOString())
    const endOfTomorrow = new Date(now())
    endOfTomorrow.setHours(0, 0, 0, 0)
    endOfTomorrow.setDate(endOfTomorrow.getDate() + 2)
    expect(args.time_max).toBe(endOfTomorrow.toISOString())
    expect(seen.at(-1)).toMatchObject({ status: 'ok', fetchedAt: now() })
    expect(seen.at(-1)!.events).toHaveLength(4)
  })

  it('reads quietly and reports nothing on success', async () => {
    const hub = fakeHub('connected')
    const report = vi.fn()
    await new CalendarGlance(hub, () => {}, now, report).refresh()
    const opts = (hub.callTool.mock.calls[0] as unknown as unknown[])[5]
    expect(opts).toEqual({ quiet: true })
    expect(report).not.toHaveBeenCalled()
  })

  it('reports a failure once per ok→error, again only after a success', async () => {
    const hub = fakeHub('connected')
    const report = vi.fn()
    const g = new CalendarGlance(hub, () => {}, now, report)
    hub.callTool.mockResolvedValueOnce({ ok: false, text: 'boom' })
    await g.refresh()
    hub.callTool.mockResolvedValueOnce({ ok: false, text: 'boom again' })
    await g.refresh()
    hub.callTool.mockRejectedValueOnce(new Error('down'))
    await g.refresh()
    expect(report).toHaveBeenCalledTimes(1)
    expect(report).toHaveBeenCalledWith('boom')
    await g.refresh() // success clears it
    hub.callTool.mockResolvedValueOnce({ ok: false, text: 'later' })
    await g.refresh()
    expect(report).toHaveBeenCalledTimes(2)
    expect(report).toHaveBeenLastCalledWith('later')
  })

  it('ok:false → status error, previous events kept', async () => {
    const hub = fakeHub('connected')
    const seen: CalendarGlanceState[] = []
    const g = new CalendarGlance(hub, (s) => seen.push(s), now)
    await g.refresh()
    hub.callTool.mockResolvedValueOnce({ ok: false, text: 'boom' })
    await g.refresh()
    expect(seen.at(-1)).toMatchObject({ status: 'error', error: 'boom' })
    expect(seen.at(-1)!.events).toHaveLength(4)
  })

  it('an unparseable reply is an error, never a throw', async () => {
    const hub = fakeHub('connected', { ok: true, text: '<html>nope</html>' })
    const seen: CalendarGlanceState[] = []
    await new CalendarGlance(hub, (s) => seen.push(s), now).refresh()
    expect(seen.at(-1)!.status).toBe('error')
  })

  it('a thrown callTool is an error', async () => {
    const hub = fakeHub('connected')
    hub.callTool.mockRejectedValueOnce(new Error('down'))
    const seen: CalendarGlanceState[] = []
    await new CalendarGlance(hub, (s) => seen.push(s), now).refresh()
    expect(seen.at(-1)).toMatchObject({ status: 'error' })
  })

  it('refreshes when google-calendar becomes connected, not on every change', async () => {
    let status = 'connecting'
    const callTool = vi.fn(async () => ({ ok: true, text: fixture }))
    const hub = { callTool, views: () => [{ manifest: { id: 'google-calendar' }, status }], tools: () => [] } as never
    const g = new CalendarGlance(hub, () => {}, now)
    await g.connectorsChanged()
    status = 'connected'
    await g.connectorsChanged()
    await g.connectorsChanged()
    expect(callTool).toHaveBeenCalledTimes(1)
  })

  it('a connect that lands mid-refresh triggers one more refresh; nothing emits after stop()', async () => {
    let status = 'connected'
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => { release = r })
    const callTool = vi.fn()
      .mockImplementationOnce(async () => { await gate; return { ok: true, text: fixture } })
      .mockImplementation(async () => ({ ok: true, text: fixture }))
    const hub = { callTool, views: () => [{ manifest: { id: 'google-calendar' }, status }], tools: () => [] } as never
    const seen: CalendarGlanceState[] = []
    const g = new CalendarGlance(hub, (s) => seen.push(s), now)
    const first = g.refresh()
    status = 'connecting'
    await g.connectorsChanged()
    status = 'connected'
    const second = g.connectorsChanged() // connected while the first read is in flight
    release()
    await Promise.all([first, second])
    expect(callTool).toHaveBeenCalledTimes(2)
    g.stop()
    const n = seen.length
    await g.refresh()
    expect(seen.length).toBe(n)
  })

  it('start() refreshes once and every 10 minutes; stop() ends it', async () => {
    vi.useFakeTimers()
    const hub = fakeHub('connected')
    const g = new CalendarGlance(hub, () => {}, now)
    g.start()
    expect(hub.callTool).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(600_000)
    expect(hub.callTool).toHaveBeenCalledTimes(2)
    g.stop()
    await vi.advanceTimersByTimeAsync(3_600_000)
    expect(hub.callTool).toHaveBeenCalledTimes(2)
    vi.useRealTimers()
  })
})
