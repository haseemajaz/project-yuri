import { describe, expect, it } from 'vitest'
import { classifyContent, isLikelyFilePath, isLikelyUrl } from './classifier'

describe('classifier', () => {
  it('respects explicit valid types', () => {
    expect(classifyContent('anything', 'pdf')).toBe('pdf')
    expect(classifyContent('anything', 'image')).toBe('image')
    expect(classifyContent('anything', 'data')).toBe('data')
    expect(classifyContent('anything', 'markdown')).toBe('markdown')
    expect(classifyContent('anything', 'code')).toBe('code')
    expect(classifyContent('anything', 'text')).toBe('text')
  })

  it('detects PDF from path or URL', () => {
    expect(classifyContent('/Users/ankur/Documents/report.pdf')).toBe('pdf')
    expect(classifyContent('~/Downloads/contract.PDF')).toBe('pdf')
    expect(classifyContent('https://example.com/spec.pdf?v=2')).toBe('pdf')
  })

  it('detects images from path or URL or data URL', () => {
    expect(classifyContent('~/Pictures/screenshot.png')).toBe('image')
    expect(classifyContent('/path/to/diagram.svg')).toBe('image')
    expect(classifyContent('https://example.com/logo.webp')).toBe('image')
    expect(classifyContent('data:image/png;base64,iVBORw0KGgo=')).toBe('image')
  })

  it('detects data from file extensions', () => {
    expect(classifyContent('/path/to/sales.csv')).toBe('data')
    expect(classifyContent('~/data/metrics.tsv')).toBe('data')
    expect(classifyContent('~/data/users.json')).toBe('data')
  })

  it('detects data from raw JSON array', () => {
    const json = JSON.stringify([
      { name: 'Alice', age: 30, score: 95 },
      { name: 'Bob', age: 25, score: 88 },
    ])
    expect(classifyContent(json)).toBe('data')
  })

  it('detects data from raw CSV text', () => {
    const csv = `Quarter,Revenue,Expenses\nQ1 2026,120000,90000\nQ2 2026,150000,95000\nQ3 2026,180000,105000`
    expect(classifyContent(csv)).toBe('data')
  })

  it('detects markdown content', () => {
    expect(classifyContent('# Meeting Notes\n\n- Topic A\n- Topic B')).toBe('markdown')
    expect(classifyContent('Here is **bold text** with [a link](https://test.com)')).toBe('markdown')
  })

  it('detects code content', () => {
    expect(classifyContent('```typescript\nconst x: number = 42;\n```')).toBe('code')
    expect(classifyContent('/src/main.ts')).toBe('code')
  })

  it('falls back to text', () => {
    expect(classifyContent('Just a simple plain sentence with no formatting.')).toBe('text')
  })

  it('correctly identifies file paths and URLs', () => {
    expect(isLikelyFilePath('/Users/ankur/file.pdf')).toBe(true)
    expect(isLikelyFilePath('~/Downloads/image.png')).toBe(true)
    expect(isLikelyFilePath('./relative/path.txt')).toBe(true)
    expect(isLikelyFilePath('Multi-line\nstring')).toBe(false)

    expect(isLikelyUrl('https://example.com/doc.pdf')).toBe(true)
    expect(isLikelyUrl('yuri-file:///path/file.png')).toBe(true)
    expect(isLikelyUrl('/local/path')).toBe(false)
  })
})
