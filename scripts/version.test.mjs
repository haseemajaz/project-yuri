import { test } from 'node:test'
import assert from 'node:assert/strict'
import { nextVersion } from './version.mjs'

test('bumps patch, minor and major', () => {
  assert.equal(nextVersion('1.1.0', 'patch'), '1.1.1')
  assert.equal(nextVersion('1.1.9', 'minor'), '1.2.0')
  assert.equal(nextVersion('1.4.2', 'major'), '2.0.0')
})

test('accepts an explicit version, with or without a leading v', () => {
  assert.equal(nextVersion('1.1.0', '1.3.0'), '1.3.0')
  assert.equal(nextVersion('1.1.0', 'v2.0.0'), '2.0.0')
  assert.equal(nextVersion('1.1.0', '2.0.0-beta.1'), '2.0.0-beta.1')
})

test('rejects nonsense and going backwards', () => {
  assert.throws(() => nextVersion('1.1.0', 'banana'), /not a version/)
  assert.throws(() => nextVersion('1.1.0', '1.0.9'), /older than/)
  assert.throws(() => nextVersion('1.1.0', '1.1.0'), /already/)
})
