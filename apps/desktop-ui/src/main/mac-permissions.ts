import { execFile } from 'child_process'
import { existsSync, promises as fs } from 'fs'
import { homedir } from 'os'
import { join } from 'path'
import { systemPreferences } from 'electron'
import {
  automationFromOsa,
  automationFromTargets,
  fdaFromProbe,
  mediaToStatus,
  type AutomationTargets,
  type MacPermissionStatuses,
} from './mac-permissions-logic'

const PERMISSIONS_FILE = join(homedir(), '.yuri', 'mac-permissions.json')
const TCC_DB_PATH = join(homedir(), 'Library', 'Application Support', 'com.apple.TCC', 'TCC.db')
const ITERM_APP_PATH = '/Applications/iTerm.app'

interface SavedPermissions {
  automation?: {
    systemEvents?: string
    iterm?: string
  }
}

async function loadSavedAutomation(itermInstalled: boolean): Promise<AutomationTargets> {
  const defaultTargets: AutomationTargets = {
    systemEvents: 'unknown',
    iterm: itermInstalled ? 'unknown' : 'not_needed',
  }

  try {
    const raw = await fs.readFile(PERMISSIONS_FILE, 'utf-8')
    const parsed: SavedPermissions = JSON.parse(raw)
    const se = parsed?.automation?.systemEvents
    const it = parsed?.automation?.iterm

    const valid = (v: unknown) =>
      v === 'granted' || v === 'missing' || v === 'unknown' || v === 'not_needed'

    return {
      systemEvents: valid(se) ? (se as AutomationTargets['systemEvents']) : 'unknown',
      iterm: !itermInstalled ? 'not_needed' : valid(it) ? (it as AutomationTargets['iterm']) : 'unknown',
    }
  } catch {
    return defaultTargets
  }
}

async function saveAutomation(targets: AutomationTargets): Promise<void> {
  try {
    await fs.mkdir(join(homedir(), '.yuri'), { recursive: true })
    let current: SavedPermissions = {}
    try {
      const raw = await fs.readFile(PERMISSIONS_FILE, 'utf-8')
      current = JSON.parse(raw)
    } catch {
      // file missing or invalid JSON
    }
    current.automation = {
      systemEvents: targets.systemEvents,
      iterm: targets.iterm,
    }
    await fs.writeFile(PERMISSIONS_FILE, JSON.stringify(current, null, 2), {
      encoding: 'utf-8',
      mode: 0o600,
    })
  } catch (err) {
    console.error('[mac-permissions] Failed to save mac-permissions.json:', err)
  }
}

async function probeFullDiskAccess(): Promise<MacPermissionStatuses['full_disk']> {
  let fileHandle: fs.FileHandle | null = null
  try {
    fileHandle = await fs.open(TCC_DB_PATH, 'r')
    return fdaFromProbe(null)
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code
    return fdaFromProbe(code ? { code } : {})
  } finally {
    if (fileHandle) {
      try {
        await fileHandle.close()
      } catch {
        // ignore close error
      }
    }
  }
}

function runOsaScript(script: string): Promise<{ code: number | null; stderr: string }> {
  return new Promise((resolve) => {
    execFile('/usr/bin/osascript', ['-e', script], { timeout: 10000 }, (error, _stdout, stderr) => {
      if (!error) {
        resolve({ code: 0, stderr: '' })
      } else {
        // execFile reports the exit status as a numeric `code`; a spawn failure or timeout has none.
        const code: unknown = (error as { code?: unknown }).code
        const exitCode = typeof code === 'number' ? code : 1
        resolve({ code: exitCode, stderr: stderr || error.message || '' })
      }
    })
  })
}

const RECHECK_MS = 60_000
let lastRecheck = 0

/**
 * The Automation row came only from the last Test, so it still read Missing after the user turned it on in
 * System Settings, and its card never cleared. A target macOS already DENIED answers -1743 at once without a
 * new prompt, so re-asking it on focus is quiet; only System Events is re-checked (always running — asking
 * iTerm could launch it) and at most once a minute. Unknown targets are never probed here: that would prompt.
 */
async function recheckDeniedSystemEvents(targets: AutomationTargets): Promise<AutomationTargets> {
  if (targets.systemEvents !== 'missing' || Date.now() - lastRecheck < RECHECK_MS) return targets
  lastRecheck = Date.now()
  const res = await runOsaScript('tell application "System Events" to get name of first process whose frontmost is true')
  const now = automationFromOsa(res.code, res.stderr)
  if (now === targets.systemEvents || now === 'unknown') return targets
  const next = { ...targets, systemEvents: now }
  await saveAutomation(next)
  return next
}

export async function readMacPermissions(): Promise<{
  statuses: MacPermissionStatuses
  automation: AutomationTargets
}> {
  if (process.platform !== 'darwin') {
    const notNeeded: MacPermissionStatuses = {
      microphone: 'not_needed',
      screen: 'not_needed',
      accessibility: 'not_needed',
      automation: 'not_needed',
      full_disk: 'not_needed',
    }
    const notNeededTargets: AutomationTargets = {
      systemEvents: 'not_needed',
      iterm: 'not_needed',
    }
    return { statuses: notNeeded, automation: notNeededTargets }
  }

  const itermInstalled = existsSync(ITERM_APP_PATH)
  const [savedTargets, fdaStatus] = await Promise.all([
    loadSavedAutomation(itermInstalled),
    probeFullDiskAccess(),
  ])
  const automationTargets = await recheckDeniedSystemEvents(savedTargets)

  const micStatus = mediaToStatus(systemPreferences.getMediaAccessStatus('microphone'))
  const screenStatus = mediaToStatus(systemPreferences.getMediaAccessStatus('screen'))
  const accessibilityTrusted = systemPreferences.isTrustedAccessibilityClient(false)
  const accessibilityStatus = accessibilityTrusted ? 'granted' : 'missing'
  const automationStatus = automationFromTargets(automationTargets)

  const statuses: MacPermissionStatuses = {
    microphone: micStatus,
    screen: screenStatus,
    accessibility: accessibilityStatus,
    automation: automationStatus,
    full_disk: fdaStatus,
  }

  return { statuses, automation: automationTargets }
}

export async function testAutomation(): Promise<AutomationTargets> {
  if (process.platform !== 'darwin') {
    return {
      systemEvents: 'not_needed',
      iterm: 'not_needed',
    }
  }

  const itermInstalled = existsSync(ITERM_APP_PATH)

  const sePromise = runOsaScript(
    'tell application "System Events" to get name of first process whose frontmost is true',
  )
  const itermPromise = itermInstalled
    ? runOsaScript('tell application "iTerm" to get version')
    : Promise.resolve({ code: 0, stderr: '' })

  const [seRes, itermRes] = await Promise.all([sePromise, itermPromise])

  const systemEventsStatus = automationFromOsa(seRes.code, seRes.stderr)
  const itermStatus = itermInstalled
    ? automationFromOsa(itermRes.code, itermRes.stderr)
    : 'not_needed'

  const targets: AutomationTargets = {
    systemEvents: systemEventsStatus,
    iterm: itermStatus,
  }

  await saveAutomation(targets)
  return targets
}
