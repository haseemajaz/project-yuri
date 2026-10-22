import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// Electron throws "Attempted to register a second handler" for a duplicate ipcMain.handle channel,
// which sent this app to app.quit() on launch. The main files can't be imported without Electron, so
// read the channels from source: registerNotchIpc() (shared with Yuri) plus this app's own registerIpc().
const channels = (file: string): string[] =>
  [...readFileSync(file, 'utf8').matchAll(/ipcMain\.(?:handle|handleOnce)\(\s*'([^']+)'/g)].map((m) => m[1]!)

describe('ipcMain.handle channels', () => {
  const shared = channels(join(__dirname, '../../../desktop-ui/src/main/notch-window.ts'))
  const own = channels(join(__dirname, 'index.ts'))
  it('finds the channels it guards', () => {
    expect(shared).toContain('notch-shortcut-error-get')
    expect(own.length).toBeGreaterThan(3)
  })
  it('registers each handle channel exactly once across the shared and own registrations', () => {
    const all = [...shared, ...own]
    const dupes = all.filter((c, i) => all.indexOf(c) !== i)
    expect(dupes).toEqual([])
  })
})
