/**
 * Today's and tomorrow's calendar events for the Home "Next up" card and the day dial, read through
 * the connector hub's `google-calendar` connector. No Gemini call: a `get_*` tool is a free read.
 *
 * `google-calendar__get_events` (workspace-mcp 2.1.0, gcalendar/calendar_tools.py) arguments used:
 *   time_min / time_max  RFC3339 range (max exclusive); calendar_id 'primary'; max_results (default 25);
 *   single_events true (recurring series expanded); detailed true (adds Location, Meeting Link, Attendees lines).
 *   `user_google_email` is declared required, but the hub's server runs with MCP_ENABLE_OAUTH21, which
 *   overrides it with the signed-in account — so it is only filled with a placeholder when the schema asks.
 * Reply (plain text), one line per event, see __fixtures__/get-events.txt:
 *   Successfully retrieved N events from calendar 'primary' for <email>:
 *   - "<title>" (Starts: <iso> [<zone>; weekday: X; ISO weekday: n], Ends: <iso> [...])
 *     then indented lines: Description (may span lines), Location, Color ID, [Creator, Organizer, Meeting Link],
 *     Attendees (comma-joined emails | None), Attendee Details (multi-line), and finally `  ID: <id> | Link: <url|No Link>`.
 *   detailed=false gives one line `- "<title>" (Starts: ..., Ends: ...) [Meeting: <url>] ID: <id> | Link: ...`, also still parsed.
 *   All-day events have a date-only (no "T") start. Empty: "No events found in calendar ...".
 * The fixture is derived from that source, NOT a live capture.
 */
import type { ConnectorHub } from '../connectors/hub'

export interface CalendarEvent {
  id: string
  title: string
  start: number
  end: number
  where?: string
  people?: number
  link?: string
}

export interface CalendarGlanceState {
  status: 'ok' | 'not_connected' | 'error'
  events: CalendarEvent[]
  fetchedAt: number | null
  error?: string
}

const CONNECTOR_ID = 'google-calendar'
const TOOL = `${CONNECTOR_ID}__get_events`
const REFRESH_MS = 10 * 60_000
// One page: events past the 50th (and its "Next page token" tail) are ignored; two days rarely have more.
const MAX_RESULTS = 50

// Basic line (detailed=false): everything on one line. Detailed header (detailed=true): the line ends at ")".
const BASIC = /^- "(.*)" \(Starts: (\S+) \[[^\]]*\], Ends: (\S+) \[[^\]]*\]\)(?: Meeting: (\S+))? ID: (\S+) \| Link: (.*?)\s*$/
const HEADER = /^- "(.*)" \(Starts: (\S+) \[[^\]]*\], Ends: (\S+) \[[^\]]*\]\)\s*$/
const TAIL = /^ {2}ID: (\S+) \| Link: (.*?)\s*$/

/** "Google Meet" etc. for a video link, when no location is set. */
function meetingLabel(url: string): string {
  if (/meet\.google\.com|hangouts\.google\.com/.test(url)) return 'Google Meet'
  if (/zoom\.us/.test(url)) return 'Zoom'
  if (/teams\.(microsoft|live)\.com/.test(url)) return 'Microsoft Teams'
  if (/webex\.com/.test(url)) return 'Webex'
  return 'Video call'
}

function build(title: string, starts: string, ends: string, id: string, htmlLink: string, d: { meeting?: string; location?: string; people?: number }): CalendarEvent | null {
  // Date-only boundaries are all-day events: they have no place on the dial.
  if (!starts.includes('T') || !ends.includes('T')) return null
  const start = Date.parse(starts)
  const end = Date.parse(ends)
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null
  const url = d.meeting ?? (/^https?:\/\//.test(htmlLink) ? htmlLink : undefined)
  const where = d.location ?? (d.meeting ? meetingLabel(d.meeting) : undefined)
  return {
    id, title, start, end,
    ...(where ? { where } : {}),
    ...(d.people ? { people: d.people } : {}),
    ...(url ? { link: url } : {}),
  }
}

/** The events of a reply, or null when the reply is not a get_events listing at all. */
function parseReply(text: string): CalendarEvent[] | null {
  const t = text.trim()
  if (/^No events (found|on this page)/.test(t)) return []
  if (!/^Successfully retrieved \d+ events? from calendar/.test(t)) return null
  const out: CalendarEvent[] = []
  let block: { title: string; starts: string; ends: string; lines: string[] } | null = null
  for (const line of t.split('\n')) {
    if (block) {
      const tail = TAIL.exec(line)
      if (!tail) { block.lines.push(line); continue }
      const field = (name: string): string | undefined => {
        // Last match wins: a multi-line description could imitate a field above the real one.
        for (let i = block!.lines.length - 1; i >= 0; i--) {
          if (block!.lines[i].startsWith(`  ${name}: `)) return block!.lines[i].slice(name.length + 4).trim()
        }
        return undefined
      }
      const loc = field('Location')
      const att = field('Attendees')
      const people = att && att !== 'None' ? att.split(',').filter((x) => x.trim()).length : 0
      const ev = build(block.title, block.starts, block.ends, tail[1], tail[2], {
        meeting: field('Meeting Link') || undefined,
        location: loc && loc !== 'No Location' ? loc : undefined,
        people,
      })
      if (ev) out.push(ev)
      block = null
      continue
    }
    const basic = BASIC.exec(line)
    if (basic) {
      const ev = build(basic[1], basic[2], basic[3], basic[5], basic[6], { meeting: basic[4] })
      if (ev) out.push(ev)
      continue
    }
    const h = HEADER.exec(line)
    if (h) block = { title: h[1], starts: h[2], ends: h[3], lines: [] }
    // anything else is an unreadable line: skipped, not fatal
  }
  return out
}

export function parseEvents(text: string): CalendarEvent[] {
  return parseReply(text) ?? []
}

type Hub = Pick<ConnectorHub, 'callTool' | 'views' | 'tools'>

/** Where a failed glance is surfaced (the activity log, §7). */
export type GlanceFailureReporter = (error: string) => void

export class CalendarGlance {
  private state: CalendarGlanceState = { status: 'not_connected', events: [], fetchedAt: null }
  private timer: ReturnType<typeof setInterval> | null = null
  private inflight: Promise<void> | null = null
  private lastStatus: string | null = null
  private disposed = false
  private rerun = false
  /** True once a failure has been reported; cleared by a success, so it is reported once per ok→error. */
  private failureReported = false

  constructor(
    private hub: Hub,
    private onChange: (g: CalendarGlanceState) => void,
    private now: () => number = Date.now,
    private reportFailure: GlanceFailureReporter = () => {},
  ) {}

  current(): CalendarGlanceState {
    return this.state
  }

  start(): void {
    if (this.timer) return
    this.disposed = false
    this.timer = setInterval(() => void this.refresh(), REFRESH_MS)
    this.timer.unref?.()
    void this.refresh()
  }

  stop(): void {
    this.disposed = true
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  /** Call on every connector change: refreshes only when google-calendar has just become connected (or dropped). */
  async connectorsChanged(): Promise<void> {
    const status = this.calendarStatus()
    const became = status === 'connected' && this.lastStatus !== 'connected'
    const dropped = status !== 'connected' && this.state.status !== 'not_connected'
    this.lastStatus = status
    if (became || dropped) {
      // A change that lands mid-refresh gets one more pass once that one settles.
      if (this.inflight) this.rerun = true
      await this.refresh()
    }
  }

  private calendarStatus(): string | null {
    try {
      return this.hub.views().find((v) => v.manifest.id === CONNECTOR_ID)?.status ?? null
    } catch {
      return null
    }
  }

  refresh(): Promise<void> {
    if (this.inflight) return this.inflight
    this.inflight = this.run().finally(() => { this.inflight = null }).then(() => {
      if (this.rerun && !this.disposed) { this.rerun = false; return this.refresh() }
      this.rerun = false
    })
    return this.inflight
  }

  private emit(next: CalendarGlanceState): void {
    if (this.disposed) return
    this.state = next
    try { this.onChange(next) } catch (e) { console.error('[YURI:calendar] change listener failed:', e) }
  }

  private async run(): Promise<void> {
    const status = this.calendarStatus()
    this.lastStatus = status
    if (status !== 'connected') {
      this.emit({ status: 'not_connected', events: [], fetchedAt: null })
      return
    }
    const at = this.now()
    const prev = this.state
    const fail = (error: string) => {
      const msg = error.slice(0, 200)
      this.emit({ status: 'error', events: prev.events, fetchedAt: prev.fetchedAt, error: msg })
      if (this.failureReported || this.disposed) return
      this.failureReported = true
      try { this.reportFailure(msg) } catch (e) { console.error('[YURI:calendar] failure report failed:', e) }
    }
    try {
      const endOfTomorrow = new Date(at)
      endOfTomorrow.setHours(0, 0, 0, 0)
      endOfTomorrow.setDate(endOfTomorrow.getDate() + 2)
      const args: Record<string, unknown> = {
        calendar_id: 'primary',
        time_min: new Date(at).toISOString(),
        time_max: endOfTomorrow.toISOString(),
        max_results: MAX_RESULTS,
        single_events: true,
        detailed: true, // location + attendees for `where` / `people`
      }
      const schema = this.hub.tools().find((t) => t.name === TOOL)?.inputSchema as { required?: string[] } | undefined
      if (schema?.required?.includes('user_google_email')) args.user_google_email = 'me'
      // Quiet: a read every 10 minutes must not fill the Activity log (or toast); failures are
      // reported once per ok→error through reportFailure instead.
      const r = await this.hub.callTool(TOOL, args, 'Yuri', undefined, undefined, { quiet: true })
      if (!r.ok) return fail(r.text)
      const events = parseReply(r.text)
      if (!events) return fail("Couldn't read the calendar reply")
      events.sort((a, b) => a.start - b.start)
      this.failureReported = false
      this.emit({ status: 'ok', events, fetchedAt: at })
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e))
    }
  }
}
