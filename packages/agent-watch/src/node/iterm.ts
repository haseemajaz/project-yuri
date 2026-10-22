import { execFile } from 'node:child_process'
import type { WatchedAgent } from './adapters/types.js'

/** The ONLY place AppleScript is built. Every value goes through `asAppleScriptString`. */

export type Osa = (script: string, timeoutMs: number) => Promise<{ stdout: string; stderr: string; code: number | null }>

const TIMEOUT_MS = 5000
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f\u0085\u2028\u2029]/

/** `w0t0p0:UUID` → `UUID`; null unless the part after ':' is a well-formed UUID. */
export function itermUuid(term: string | undefined): string | null {
  if (!term) return null
  const i = term.indexOf(':')
  const id = i < 0 ? '' : term.slice(i + 1)
  return UUID_RE.test(id) ? id : null
}

/** A safe AppleScript string literal: `"` and `\` escaped, control characters spelled as expressions (never raw). */
export function asAppleScriptString(s: string): string {
  const parts: string[] = []
  let cur = ''
  const flush = () => {
    parts.push(`"${cur}"`)
    cur = ''
  }
  for (const ch of s) {
    const c = ch.codePointAt(0)!
    if (ch === '"') cur += '\\"'
    else if (ch === '\\') cur += '\\\\'
    else if (ch === '\n') (flush(), parts.push('linefeed'))
    else if (ch === '\r') (flush(), parts.push('return'))
    else if (ch === '\t') (flush(), parts.push('tab'))
    else if (c === 0x85 || c === 0x2028 || c === 0x2029) (flush(), parts.push(`(character id ${c})`))
    else if (c < 0x20 || c === 0x7f) (flush(), parts.push(`(ASCII character ${c})`))
    else cur += ch
  }
  flush()
  // Empty literals between expressions are noise; keep one if nothing else remains.
  const kept = parts.filter((p) => p !== '""')
  return kept.length === 0 ? '""' : kept.join(' & ')
}

const defaultOsa: Osa = (script, timeoutMs) =>
  new Promise((resolve) => {
    execFile('/usr/bin/osascript', ['-e', script], { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (!err) return resolve({ stdout: String(stdout), stderr: String(stderr), code: 0 })
      const e = err as NodeJS.ErrnoException & { killed?: boolean }
      resolve({ stdout: String(stdout ?? ''), stderr: String(stderr ?? ''), code: e.killed || typeof e.code !== 'number' ? null : e.code })
    })
  })

type Run = { stdout: string; stderr: string; code: number | null }
const isDenied = (r: Run) => r.code !== 0 && /-1743|not authori[sz]ed/i.test(r.stderr)
const marker = (r: Run, m: string) => r.code === 0 && r.stdout.replace(/^\s+/, '').startsWith(m)

const RUNNING = 'application "iTerm" is running'

/** Find the session whose unique id is `uuid` and run `body` (which sees `w`, `t`, `s`); GONE when absent or iTerm not running. */
function onSession(uuid: string, body: string): string {
  return `if not (${RUNNING}) then return "GONE"
tell application "iTerm"
  repeat with w in windows
    repeat with t in tabs of w
      repeat with s in sessions of t
        if (unique id of s) is ${asAppleScriptString(uuid)} then
${body}
        end if
      end repeat
    end repeat
  end repeat
end tell
return "GONE"`
}

export function createITerm(deps: { osa?: Osa } = {}) {
  const osa = deps.osa ?? defaultOsa
  const run = (script: string) => osa(script, TIMEOUT_MS)

  return {
    /** The session's visible text; `gone` = not found / iTerm not running / unreadable, `denied` = Automation not granted. */
    async contents(uuid: string): Promise<{ ok: true; text: string } | { ok: false; reason: 'gone' | 'denied' }> {
      if (!UUID_RE.test(uuid)) return { ok: false, reason: 'gone' }
      const r = await run(onSession(uuid, '          return "OK" & linefeed & (contents of s)'))
      if (isDenied(r)) return { ok: false, reason: 'denied' }
      if (r.code !== 0) return { ok: false, reason: 'gone' }
      const out = r.stdout.replace(/\r\n?/g, '\n')
      if (!out.startsWith('OK\n') && out !== 'OK') return { ok: false, reason: 'gone' }
      let text = out.slice(3)
      if (text.endsWith('\n')) text = text.slice(0, -1) // osascript's own trailing newline
      return { ok: true, text }
    },

    /** One line of text + Enter into that exact session. A timeout / unknown error is 'failed' and is never retried. */
    async writeText(uuid: string, text: string): Promise<'ok' | 'gone' | 'denied' | 'failed'> {
      if (!UUID_RE.test(uuid)) return 'gone'
      if (!text.trim() || CONTROL_RE.test(text)) return 'failed' // write text presses Enter per line; one line only
      const r = await run(onSession(uuid, `          tell s to write text ${asAppleScriptString(text)}\n          return "OK"`))
      if (isDenied(r)) return 'denied'
      if (marker(r, 'OK')) return 'ok'
      if (marker(r, 'GONE')) return 'gone'
      return 'failed'
    },

    async focus(uuid: string): Promise<'ok' | 'gone' | 'denied' | 'failed'> {
      if (!UUID_RE.test(uuid)) return 'gone'
      const r = await run(
        onSession(uuid, `          select w\n          tell w to select t\n          tell t to select s\n          activate\n          return "OK"`),
      )
      if (isDenied(r)) return 'denied'
      if (marker(r, 'OK')) return 'ok'
      if (marker(r, 'GONE')) return 'gone'
      return 'failed'
    },

    /**
     * A NEW tab (or window, launching iTerm if needed) running `cd '<cwd>' && <command>` in the login
     * shell. The text goes into the session of the tab/window this script created — never "the current
     * session", which could be another tab (focus moved, a hotkey window, restored windows after launch).
     * A tab is created on every path, so an extra empty window is the worst case, never an existing tab.
     */
    async openTab(cwd: string, command: string): Promise<'ok' | 'denied' | 'failed'> {
      if (!cwd.startsWith('/') || CONTROL_RE.test(cwd)) return 'failed'
      if (!command.trim() || CONTROL_RE.test(command)) return 'failed'
      const line = `cd '${cwd.replace(/'/g, `'\\''`)}' && ${command}`
      const r = await run(`tell application "iTerm"
  activate
  if (count of windows) is 0 then
    set w to (create window with default profile)
    set s to current session of w
  else
    tell current window
      set t to (create tab with default profile)
    end tell
    set s to current session of t
  end if
  tell s to write text ${asAppleScriptString(line)}
end tell
return "OK"`)
      if (isDenied(r)) return 'denied'
      return marker(r, 'OK') ? 'ok' : 'failed'
    },

    /** Never launches iTerm: not running → 'unknown'. */
    async permission(): Promise<'granted' | 'denied' | 'unknown'> {
      const r = await run(`if ${RUNNING} then
  tell application "iTerm" to get version
  return "OK"
end if
return "NOTRUNNING"`)
      if (isDenied(r)) return 'denied'
      return marker(r, 'OK') ? 'granted' : 'unknown'
    },
  }
}

// ---- mid-typing heuristic: fail-safe, true whenever unsure ----

const RULE_RE = /^[\s╭╰╮╯│]*[─━]{3,}[\s╭╰╮╯│]*$/
const BOX_CHARS = /[│|▌█┃]/g

function bottomLines(contents: string, n: number): string[] {
  return contents
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.replace(/\s+$/, ''))
    .filter((l) => l.trim() !== '')
    .slice(-n)
}

const CLAUDE_PLACEHOLDER = /^Try "[^"]*"$/
// Only status / hint lines may follow the box; a shell prompt (or a pile of output) means it is not the bottom.
const SHELL_PROMPT = /^\s*[$%#➜❯]|[$%#]\s*$|@\S+.*[$%#]\s*$/
const tailIsHints = (tail: string[]) => tail.length <= 3 && !tail.some((l) => SHELL_PROMPT.test(l))

/** Where the agent's input stands: `empty` (safe to type), `typing` (or unsure — Send anyway may override)
 *  or `not_agent` (this is not the agent's prompt: a shell, a menu, another program — never overridable). */
export type PromptState = 'empty' | 'typing' | 'not_agent'

// A numbered choice with the selection marker: a permission/menu dialog, where typed text + Enter picks an option.
const MENU_RE = /^\s*[│|]?\s*[❯>]\s*\d+\.\s/

function claudeState(ls: string[]): PromptState {
  if (ls.some((l) => MENU_RE.test(l))) return 'not_agent'
  for (let i = ls.length - 1; i >= 0; i--) {
    const m = /^\s*(│\s*)?[>❯](?:\s(.*))?$/.exec(ls[i]!)
    if (!m) continue
    const bordered = !!m[1] || RULE_RE.test(ls[i - 1] ?? '') || RULE_RE.test(ls[i + 1] ?? '')
    if (!bordered) continue
    const typed = (m[2] ?? '').replace(/[│|]\s*$/, '').trim()
    // Continuation lines of a multi-line input, up to the box's bottom edge.
    let typedMore = typed !== '' && !CLAUDE_PLACEHOLDER.test(typed)
    for (let j = i + 1; j < ls.length; j++) {
      const l = ls[j]!
      // Only status / hint lines may follow the box; anything else (a shell prompt after Claude exited) is not Claude.
      if (/^\s*╰/.test(l) || RULE_RE.test(l)) return !tailIsHints(ls.slice(j + 1)) ? 'not_agent' : typedMore ? 'typing' : 'empty'
      if (l.replace(BOX_CHARS, '').trim() !== '') typedMore = true
    }
    return 'typing' // no bottom edge seen: unsure, but it is Claude's prompt
  }
  return 'not_agent'
}

const OPENCODE_PLACEHOLDER = /^Ask anything(\.\.\.)?(\s+"[^"]*")?$/

function opencodeState(ls: string[]): PromptState {
  let status = -1
  for (let i = ls.length - 1; i >= 0; i--) if (/·.*\bOpenCode\s*$/.test(ls[i]!)) (status = i, (i = -1))
  if (status < 0) return 'not_agent'
  if (!ls.slice(status + 1).some((l) => /ctrl\+p\s+commands/i.test(l))) return 'typing'
  let found = false
  for (let i = status - 1; i >= 0 && /^\s*[▌█┃]/.test(ls[i]!); i--) {
    found = true
    const t = ls[i]!.replace(BOX_CHARS, '').trim()
    if (t !== '' && !OPENCODE_PLACEHOLDER.test(t)) return 'typing'
  }
  return found ? 'empty' : 'typing'
}

function agyState(ls: string[]): PromptState {
  if (ls.some((l) => /Run this command\?/i.test(l) || /^\s*[❯>]?\s*\d\.\s+(Yes|No)\b/.test(l))) return 'not_agent' // a menu, not the prompt
  const rules: number[] = []
  ls.forEach((l, i) => {
    if (/^\s*[─━]{4,}\s*$/.test(l)) rules.push(i)
  })
  if (rules.length < 2) return 'not_agent'
  const top = rules[rules.length - 2]!
  const bottom = rules[rules.length - 1]!
  if (!ls.slice(bottom + 1).some((l) => /Gemini[^\n]*·/.test(l))) return 'not_agent'
  const between = ls.slice(top + 1, bottom)
  if (between.length === 0) return 'typing'
  const m = /^\s*>(?:\s(.*))?$/.exec(between[0]!)
  if (!m) return 'typing'
  if ((m[1] ?? '').trim() !== '') return 'typing'
  return between.slice(1).some((l) => l.trim() !== '') ? 'typing' : 'empty'
}

/**
 * Hermes's screen has not been captured, so nothing here can prove its input is empty: a shell prompt
 * at the bottom is not Hermes, anything else is "unsure" (typing), which the user may override.
 */
function hermesState(ls: string[]): PromptState {
  // ❯ and > are not tested: a prompt_toolkit REPL may well use them.
  return /^\s*➜|[$%#]\s*$/.test(ls[ls.length - 1] ?? '') ? 'not_agent' : 'typing'
}

/** The agent's prompt as seen on screen. Fail-safe: unsure is never `empty`. */
export function promptState(contents: string, agent: WatchedAgent): PromptState {
  const ls = bottomLines(contents, agent === 'claude' ? 10 : 14)
  if (ls.length === 0) return 'not_agent'
  switch (agent) {
    case 'claude':
      return claudeState(ls)
    case 'opencode':
      return opencodeState(ls)
    case 'antigravity':
      return agyState(ls)
    case 'hermes':
      return hermesState(ls)
    default:
      return 'not_agent'
  }
}

/** True when the agent's input is (or may be) being typed in. Unsure — including "this isn't that agent's screen" — is true. */
export function looksMidTyping(contents: string, agent: WatchedAgent): boolean {
  return promptState(contents, agent) !== 'empty'
}
