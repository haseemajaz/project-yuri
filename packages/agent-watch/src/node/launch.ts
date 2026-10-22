import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import type { WatchedAgent } from './adapters/types.js'

/**
 * Command lines for a NEW iTerm2 tab (openTab prefixes `cd '<cwd>' && ` and appends this UNESCAPED),
 * so everything interpolated here is validated first. This module is a shell-injection boundary.
 */
export type LaunchKind = { kind: 'start' } | { kind: 'resume'; sessionId: string } | { kind: 'handoff'; taskFile: string }

const BIN: Record<WatchedAgent, string> = { claude: 'claude', opencode: 'opencode', antigravity: 'agy', hermes: 'hermes' }
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]*$/
const DIR_RE = /^yuri-handoff-[A-Za-z0-9]+$/
// eslint-disable-next-line no-control-regex
const BAD_PATH_RE = /['\u0000-\u001f\u007f\u0085\u2028\u2029]/

function resumeArgs(agent: WatchedAgent, id: string): string {
  switch (agent) {
    case 'claude': return `--resume '${id}'`
    case 'opencode': return `-s '${id}'`
    case 'antigravity': return `--conversation='${id}'`
    case 'hermes': return `--resume '${id}'`
  }
}

// Initial-prompt flag, per the verified CLI spike. claude takes a positional prompt (interactive);
// agy needs --prompt-interactive (--prompt is print mode).
// hermes has none: `-z PROMPT` and `chat -q` are one-shot (print and exit), so it can't take a hand-off.
const PROMPT_FLAG: Record<WatchedAgent, string | null> = { claude: '', opencode: '--prompt ', antigravity: '--prompt-interactive ', hermes: null }

/** Whether a hand-off can start this agent with the text as its first prompt. */
export function canHandOff(agent: WatchedAgent): boolean {
  return Object.prototype.hasOwnProperty.call(PROMPT_FLAG, agent) && PROMPT_FLAG[agent] !== null
}

/** The `yuri-handoff-*` dir of a task file, or null unless it is `<os.tmpdir()>/yuri-handoff-X/task.txt`. */
function ownedTaskDir(file: unknown): string | null {
  if (typeof file !== 'string' || !file.startsWith('/') || BAD_PATH_RE.test(file)) return null
  if (basename(file) !== 'task.txt') return null
  const dir = dirname(file)
  if (!DIR_RE.test(basename(dir))) return null
  const parent = dirname(dir)
  let ok = parent === tmpdir()
  if (!ok) {
    try { ok = realpathSync(parent) === realpathSync(tmpdir()) } catch { ok = false }
  }
  return ok ? dir : null
}

export function launchCommand(agent: WatchedAgent, k: LaunchKind): string {
  if (!Object.prototype.hasOwnProperty.call(BIN, agent)) throw new Error('Unknown agent')
  const bin = BIN[agent]
  if (k.kind === 'start') return bin
  if (k.kind === 'resume') {
    if (typeof k.sessionId !== 'string' || !ID_RE.test(k.sessionId)) throw new Error('Invalid session id')
    return `${bin} ${resumeArgs(agent, k.sessionId)}`
  }
  if (k.kind !== 'handoff') throw new Error('Unknown launch kind')
  if (!canHandOff(agent)) throw new Error(`${bin} has no interactive first-prompt flag, so a hand-off to it is not supported`)
  const dir = ownedTaskDir(k.taskFile)
  if (!dir) throw new Error('Invalid task file path')
  // One compound chained with && so openTab's `cd '<cwd>' && ` guards ALL of it: if cd fails nothing
  // runs and the file is kept (discardTaskFile). Otherwise the shell reads the text, deletes the dir
  // before exec, and the agent receives exactly one argv element ("$T" is not re-split or re-expanded).
  return `{ T="$(cat '${k.taskFile}')" && ${['rm', '-rf'].join(' ')} '${dir}' && ${bin} ${PROMPT_FLAG[agent] ?? ''}"$T"; }`
}

/** Removes a hand-off's temp dir (confirm expired / cancelled). Only ever deletes `<tmpdir>/yuri-handoff-*`. */
export function discardTaskFile(file: string): void {
  const dir = ownedTaskDir(file)
  if (dir) rmSync(dir, { recursive: true, force: true })
}

/**
 * Writes hand-off text to `<dir or os.tmpdir()>/yuri-handoff-<random>/task.txt` (dir 0700, file 0600).
 * `"$(cat file)"` strips trailing newlines, so those do not survive. Text starting with '-' is
 * refused: claude's positional prompt would parse it as a flag (`claude --help` documents no `--`
 * separator), and opencode/agy's flag-value handling of a leading '-' is unverified.
 * Note: the launch command only accepts files under os.tmpdir() (the default dir).
 */
export function writeTaskFile(text: string, dir: string = tmpdir()): string {
  if (!text) throw new Error('Nothing to hand off')
  if (text.startsWith('-')) throw new Error("Hand-off text can't start with '-'; reword it")
  const d = mkdtempSync(join(dir, 'yuri-handoff-'))
  const file = join(d, 'task.txt')
  writeFileSync(file, text, { mode: 0o600 })
  return file
}
