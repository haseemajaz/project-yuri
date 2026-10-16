// The app's version, set in one place for every package that ships it.
//
//   pnpm version:set patch | minor | major | 1.2.0
//
// apps/desktop-ui is what electron-builder packages (and what the rail shows);
// apps/daemon is bundled inside it, so the two move together. packages/* are
// internal workspace libraries and keep their own versions.

import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const SEMVER = /^(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z.-]+)?$/

/** The version to move to from `current`, given a bump kind or an explicit version. */
export function nextVersion(current, request) {
  const cur = SEMVER.exec(current)
  if (!cur) throw new Error(`Current version "${current}" is not a version (x.y.z).`)
  const [maj, min, pat] = cur.slice(1, 4).map(Number)
  if (request === 'patch') return `${maj}.${min}.${pat + 1}`
  if (request === 'minor') return `${maj}.${min + 1}.0`
  if (request === 'major') return `${maj + 1}.0.0`
  const want = String(request ?? '').trim().replace(/^v/, '')
  const m = SEMVER.exec(want)
  if (!m) throw new Error(`"${request}" is not a version — use patch, minor, major or x.y.z.`)
  if (want === current) throw new Error(`The app is already at ${current}.`)
  const a = m.slice(1, 4).map(Number)
  const older = a[0] < maj || (a[0] === maj && (a[1] < min || (a[1] === min && a[2] < pat)))
  if (older) throw new Error(`${want} is older than the current ${current}.`)
  return want
}

export const APP_PACKAGES = ['apps/desktop-ui/package.json', 'apps/daemon/package.json']

function main() {
  const request = process.argv[2]
  if (!request) {
    console.error('Usage: pnpm version:set <patch|minor|major|x.y.z>')
    process.exit(1)
  }
  const root = join(dirname(fileURLToPath(import.meta.url)), '..')
  const current = JSON.parse(readFileSync(join(root, APP_PACKAGES[0]), 'utf8')).version
  let next
  try {
    next = nextVersion(current, request)
  } catch (err) {
    console.error(err.message)
    process.exit(1)
  }
  for (const rel of APP_PACKAGES) {
    const file = join(root, rel)
    const pkg = JSON.parse(readFileSync(file, 'utf8'))
    pkg.version = next
    writeFileSync(file, `${JSON.stringify(pkg, null, 2)}\n`)
    console.log(`${rel}: ${next}`)
  }
  console.log(`Version ${current} → ${next}. Commit when ready (nothing was committed or tagged).`)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main()
