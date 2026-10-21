// The notch's own settings. They live in their own file, not in the host app's config,
// so they can move with the notch if it ever ships on its own. Parsing never throws: a
// hand-edited or half-written file degrades to defaults field by field.

export type AlertStyle = 'off' | 'banner' | 'card'

export interface NotchSettings {
  version: 1
  /** Master switch: the notch replaces the menu-bar tray. */
  enabled: boolean
  showYuriJobs: boolean
  voiceApprovals: boolean
  watch: { claude: boolean; opencode: boolean; antigravity: boolean; hermes: boolean }
  typeIntoITerm: boolean
  /** How long a hook-held prompt waits for the notch before going back to the terminal. */
  holdSeconds: number
  alerts: AlertStyle
  /** An Electron accelerator. */
  shortcut: string
  pillWithoutNotch: boolean
  showOverFullScreen: boolean
  setupDone: boolean
  /** Where the folded notch was dropped, per display id: centre x / display width (0..1). Absent = centred. */
  position?: Record<string, number>
}

export const HOLD_SECONDS_MIN = 10
export const HOLD_SECONDS_MAX = 300

export const DEFAULT_NOTCH_SETTINGS: NotchSettings = Object.freeze({
  version: 1,
  enabled: false,
  showYuriJobs: true,
  voiceApprovals: true,
  watch: Object.freeze({ claude: false, opencode: false, antigravity: false, hermes: false }),
  typeIntoITerm: false,
  holdSeconds: 30,
  alerts: 'banner',
  shortcut: 'Alt+Space',
  pillWithoutNotch: true,
  showOverFullScreen: true,
  setupDone: false,
}) as NotchSettings

const ALERTS: readonly AlertStyle[] = ['off', 'banner', 'card']
const BOOL_FIELDS = [
  'enabled', 'showYuriJobs', 'voiceApprovals', 'typeIntoITerm',
  'pillWithoutNotch', 'showOverFullScreen', 'setupDone',
] as const

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

export function parseNotchSettings(raw: unknown): NotchSettings {
  const d = DEFAULT_NOTCH_SETTINGS
  const out: NotchSettings = { ...d, watch: { ...d.watch } }
  if (!isRecord(raw)) return out

  for (const k of BOOL_FIELDS) {
    if (typeof raw[k] === 'boolean') out[k] = raw[k] as boolean
  }
  if (isRecord(raw.watch)) {
    for (const k of ['claude', 'opencode', 'antigravity', 'hermes'] as const) {
      if (typeof raw.watch[k] === 'boolean') out.watch[k] = raw.watch[k] as boolean
    }
    // Legacy files (before the Gemini CLI was replaced by Antigravity) used `gemini`.
    if (typeof raw.watch.antigravity !== 'boolean' && typeof raw.watch.gemini === 'boolean') {
      out.watch.antigravity = raw.watch.gemini
    }
  }
  if (typeof raw.holdSeconds === 'number' && Number.isFinite(raw.holdSeconds)) {
    out.holdSeconds = Math.min(HOLD_SECONDS_MAX, Math.max(HOLD_SECONDS_MIN, Math.round(raw.holdSeconds)))
  }
  if (ALERTS.includes(raw.alerts as AlertStyle)) out.alerts = raw.alerts as AlertStyle
  if (typeof raw.shortcut === 'string' && raw.shortcut.trim()) out.shortcut = raw.shortcut.trim()
  if (isRecord(raw.position)) {
    const pos: Record<string, number> = {}
    for (const [id, f] of Object.entries(raw.position)) {
      if (typeof f === 'number' && Number.isFinite(f) && f >= 0 && f <= 1) pos[id] = f
    }
    if (Object.keys(pos).length > 0) out.position = pos
  }
  return out
}

export function mergeNotchSettings(cur: NotchSettings, patch: Partial<NotchSettings>): NotchSettings {
  return parseNotchSettings({ ...cur, ...patch, watch: { ...cur.watch, ...(patch.watch ?? {}) } })
}
