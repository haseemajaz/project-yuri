// Compiles native/yuri-temps.swift into dist/yuri-temps (the temperature reader for the Home
// "This Mac" card). macOS only, and only where swiftc exists (Xcode or its Command Line Tools):
// anywhere else it skips with a note, and the daemon falls back to the OS thermal state.
// dist/ ships whole as Resources/daemon/dist (electron-builder extraResources), so nothing else
// has to stage it.
import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const src = path.join(root, 'native', 'yuri-temps.swift')
const out = path.join(root, 'dist', 'yuri-temps')

if (process.platform !== 'darwin') {
  console.log('yuri-temps: not macOS, skipped')
  process.exit(0)
}
try {
  execFileSync('xcrun', ['--find', 'swiftc'], { stdio: 'ignore' })
} catch {
  console.warn('yuri-temps: swiftc not found (install Xcode Command Line Tools), skipped — Heat will show the OS thermal state')
  process.exit(0)
}
mkdirSync(path.dirname(out), { recursive: true })
execFileSync('xcrun', ['swiftc', '-O', '-framework', 'IOKit', src, '-o', out], { stdio: 'inherit' })
console.log(`yuri-temps: built ${path.relative(root, out)}`)
