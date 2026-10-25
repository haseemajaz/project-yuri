import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/** Non-empty lines of a recorded/synthetic agy fixture (tests only). */
export const fixtureLines = (name: string): string[] =>
  readFileSync(join(__dirname, '__fixtures__', name), 'utf8').split('\n').filter((l) => l.trim())
