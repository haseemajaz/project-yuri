import { describe, expect, it } from 'vitest'
import { shouldDrop } from './stage-daemon-deps.mjs'

/**
 * These rules decide what lands in the DMG. Two of them have already shipped a
 * broken build once, so they are pinned here.
 */
describe('shouldDrop', () => {
  it('keeps the ancestors of the host platform binary', () => {
    // cpSync filters DIRECTORIES too, so dropping an ancestor prunes the whole
    // subtree. An earlier regex matched `bin/napi-v3/darwin` and silently
    // shipped an onnxruntime with no binaries at all.
    for (const dir of ['/bin', '/bin/napi-v3', `/bin/napi-v3/${process.platform}`]) {
      expect(shouldDrop(dir), dir).toBe(false)
    }
    expect(shouldDrop(`/bin/napi-v3/${process.platform}/${process.arch}/onnxruntime_binding.node`))
      .toBe(false)
  })

  it('drops binaries for other platforms and architectures', () => {
    const otherPlatform = process.platform === 'win32' ? 'linux' : 'win32'
    const otherArch = process.arch === 'x64' ? 'arm64' : 'x64'
    expect(shouldDrop(`/bin/napi-v3/${otherPlatform}/x64/x.node`)).toBe(true)
    expect(shouldDrop(`/bin/napi-v3/${process.platform}/${otherArch}/x.node`)).toBe(true)
  })

  it('keeps the Node build of transformers and drops the browser ones', () => {
    expect(shouldDrop('/dist/transformers.node.mjs')).toBe(false)
    expect(shouldDrop('/dist/transformers.node.cjs')).toBe(false)
    expect(shouldDrop('/dist/transformers.web.js')).toBe(true)
    expect(shouldDrop('/dist/transformers.min.js')).toBe(true)
  })

  it('drops source maps and the standalone WASM runtime', () => {
    expect(shouldDrop('/dist/transformers.js.map')).toBe(true)
    expect(shouldDrop('/dist/ort-wasm-simd-threaded.jsep.wasm')).toBe(true)
  })

  it('drops build inputs and any model cache that leaked into node_modules', () => {
    // A .cache here would put the 384 MB model inside the read-only bundle,
    // which is the bug the whole ~/.yuri/models change exists to fix.
    expect(shouldDrop('/.cache/Xenova/wavlm-base-plus-sv/onnx/model.onnx')).toBe(true)
    expect(shouldDrop('/deps/sqlite3.c')).toBe(true)
    expect(shouldDrop('/prebuilds/darwin-arm64/x.node')).toBe(true)
  })

  it('keeps ordinary library code', () => {
    for (const keep of ['/lib/index.js', '/package.json', '/build/Release/better_sqlite3.node']) {
      expect(shouldDrop(keep), keep).toBe(false)
    }
  })
})
