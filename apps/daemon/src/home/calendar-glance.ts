/**
 * Today's and tomorrow's calendar events for the Home "Next up" card and the day dial, read through
 * the connector hub's `google-calendar` connector. No Gemini call: a `get_*` tool is a free read.
 *
 * `google-calendar__get_events` (workspace-mcp 2.1.0, gcalendar/calendar_tools.py) arguments used:
 *   time_min / time_max  RFC3339 range (max exclusive); calendar_id 'primary'; max_results (default 25);
 *   single_events true (recurring series expanded); detailed false.
 *   `user_google_email` is declared required, but the hub's server runs with MCP_ENABLE_OAUTH21, which
 *   overrides it with the signed-in account — so it is only filled with a placeholder when the schema asks.
 * Reply (plain text), one line per event, see __fixtures__/get-events.txt:
 *   Successfully retrieved N events from calendar 'primary' for <email>:
 *   - "<title>" (Starts: <iso> [<zone>; weekday: X; ISO weekday: n], Ends: <iso> [...]) [Meeting: <url>] ID: <id> | Link: <url|No Link>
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
const MAX_RESULTS = 50

const LINE = /^- "(.*)" \(Starts: (\S+) \[[^\]]*\], Ends: (\S+) \[[^\]]*\]\)(?: Meeting: (\S+))? ID: (\S+) \| Link: (.*?)\s*$/

/** The events of a reply, or null when the reply is not a get_events listing at all. */
function parseReply(text: string): CalendarEvent[] | null {
  const t = text.trim()
  if (/^No events (found|on this page)/.test(t)) return []
  if (!/^Successfully retrieved \d+ events? from calendar/.test(t)) return null
  const out: CalendarEvent[] = []
  for (const line of t.split('\n')) {
    const m = LINE.exec(line)
    if (!m) continue // an unreadable line is skipped, not fatal
    const [, title, starts, ends, meeting, id, link] = m
    // Date-only boundaries are all-day events: they have no place on the dial.
    if (!starts.includes('T') || !ends.includes('T')) continue
    const start = Date.parse(starts)
    const end = Date.parse(ends)
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue
    const url = meeting ?? (/^https?:\/\//.test(link) ? link : undefined)
    out.push({ id, title, start, end, ...(url ? { link: url } : {}) })
  }
  return out
}

export function parseEvents(text: string): CalendarEvent[] {
  return parseReply(text) ?? []
}

type Hub = Pick<ConnectorHub, 'callTool' | 'views' | 'tools'>

export class CalendarGlance {
  private state: CalendarGlanceState = { status: 'not_connected', events: [], fetchedAt: null }
  private timer: ReturnType<typeof setInterval> | null = null
  private inflight: Promise<void> | null = null
  private lastStatus: string | null = null

  constructor(
    private hub: Hub,
    private onChange: (g: CalendarGlanceState) => void,
    private now: () => number = Date.now,
  ) {}

  current(): CalendarGlanceState {
    return this.state
  }

  start(): void {
    if (this.timer) return
    this.timer = setInterval(() => void this.refresh(), REFRESH_MS)
    this.timer.unref?.()
    void this.refresh()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  /** Call on every connector change: refreshes only when google-calendar has just become connected (or dropped). */
  async connectorsChanged(): Promise<void> {
    const status = this.calendarStatus()
    const became = status === 'connected' && this.lastStatus !== 'connected'
    const dropped = status !== 'connected' && this.state.status !== 'not_connected'
    this.lastStatus = status
    if (became || dropped) await this.refresh()
  }

  private calendarStatus(): string | null {
    try {
      return this.hub.views().find((v) => v.manifest.id === CONNECTOR_ID)?.status ?? null
    } catch {
      return null
    }
  }

  refresh(): Promise<void> {
    if (!this.inflight) this.inflight = this.run().finally(() => { this.inflight = null })
    return this.inflight
  }

  private emit(next: CalendarGlanceState): void {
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
    const fail = (error: string) =>
      this.emit({ status: 'error', events: prev.events, fetchedAt: prev.fetchedAt, error: error.slice(0, 200) })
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
        detailed: false,
      }
      const schema = this.hub.tools().find((t) => t.name === TOOL)?.inputSchema as { required?: string[] } | undefined
      if (schema?.required?.includes('user_google_email')) args.user_google_email = 'me'
      const r = await this.hub.callTool(TOOL, args, 'Yuri')
      if (!r.ok) return fail(r.text)
      const events = parseReply(r.text)
      if (!events) return fail("Couldn't read the calendar reply")
      events.sort((a, b) => a.start - b.start)
      this.emit({ status: 'ok', events, fetchedAt: at })
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e))
    }
  }
}
