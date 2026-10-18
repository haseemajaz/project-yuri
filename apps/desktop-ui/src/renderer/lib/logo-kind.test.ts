import { describe, expect, it } from 'vitest'
import { logoKind } from './logo-kind'

describe('logoKind', () => {
  it('treats an SVG data URI as a mask glyph', () => {
    expect(logoKind('data:image/svg+xml;base64,PHN2Zy8+')).toBe('svg')
  })
  it('treats other image data URIs as raster', () => {
    for (const t of ['png', 'jpeg', 'webp', 'gif', 'x-icon', 'vnd.microsoft.icon']) {
      expect(logoKind(`data:image/${t};base64,AAAA`)).toBe('raster')
    }
  })
  it('refuses anything that is not an inline image', () => {
    for (const v of [undefined, '', 'https://x.example/l.png', 'javascript:alert(1)', 'data:text/html;base64,AA==', 'data:image/png;base64,AA" onerror="x', 'data:image/png,raw', 'data:image/svg+xml;utf8,<svg/>', 'file:///a.png']) {
      expect(logoKind(v)).toBeNull()
    }
  })
})
