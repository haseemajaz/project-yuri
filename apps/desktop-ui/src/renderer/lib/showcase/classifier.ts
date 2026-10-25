export type ShowcaseType = 'pdf' | 'image' | 'data' | 'markdown' | 'code' | 'text'

const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico'])
const DATA_EXTENSIONS = new Set(['csv', 'tsv', 'json'])
const CODE_EXTENSIONS = new Set([
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'py', 'rs', 'go', 'sh', 'bash', 'zsh',
  'css', 'scss', 'html', 'yaml', 'yml', 'toml', 'sql', 'c', 'cpp', 'h', 'java', 'kt'
])

export function isLikelyUrl(content: string): boolean {
  const trimmed = (content || '').trim()
  return (
    trimmed.startsWith('http://') ||
    trimmed.startsWith('https://') ||
    trimmed.startsWith('file://') ||
    trimmed.startsWith('yuri-file://')
  )
}

export function isLikelyFilePath(content: string): boolean {
  const trimmed = (content || '').trim()
  if (!trimmed || trimmed.includes('\n')) return false
  if (trimmed.startsWith('/') || trimmed.startsWith('~/') || trimmed.startsWith('./') || trimmed.startsWith('../')) {
    return true
  }
  // Check if it has a file extension
  const lastDot = trimmed.lastIndexOf('.')
  if (lastDot > 0 && lastDot < trimmed.length - 1) {
    const ext = trimmed.slice(lastDot + 1).toLowerCase()
    return IMAGE_EXTENSIONS.has(ext) || DATA_EXTENSIONS.has(ext) || CODE_EXTENSIONS.has(ext) || ext === 'pdf' || ext === 'md'
  }
  return false
}

function getPathExtension(content: string): string {
  try {
    let clean = content.trim()
    if (isLikelyUrl(clean)) {
      clean = new URL(clean).pathname
    }
    const lastDot = clean.lastIndexOf('.')
    if (lastDot >= 0) {
      return clean.slice(lastDot + 1).toLowerCase()
    }
  } catch {}
  return ''
}

export function classifyContent(content: string, explicitType?: string): ShowcaseType {
  const raw = (content || '').trim()
  if (explicitType && explicitType !== 'auto') {
    const normalized = explicitType.toLowerCase() as ShowcaseType
    if (['pdf', 'image', 'data', 'markdown', 'code', 'text'].includes(normalized)) {
      return normalized
    }
  }

  if (raw.startsWith('data:image/')) return 'image'

  const ext = getPathExtension(raw)
  if (ext === 'pdf') return 'pdf'
  if (IMAGE_EXTENSIONS.has(ext)) return 'image'
  if (DATA_EXTENSIONS.has(ext)) return 'data'
  if (ext === 'md') return 'markdown'
  if (CODE_EXTENSIONS.has(ext)) return 'code'

  // If multi-line or text content, inspect structure
  // Check for JSON array or object
  if ((raw.startsWith('[') && raw.endsWith(']')) || (raw.startsWith('{') && raw.endsWith('}'))) {
    try {
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed) && parsed.length > 0 && typeof parsed[0] === 'object') {
        return 'data'
      }
      if (typeof parsed === 'object' && parsed !== null && Object.keys(parsed).length > 0) {
        return 'data'
      }
    } catch {}
  }

  // Check for CSV format (at least 2 lines, comma or tab separated with matching count)
  const lines = raw.split(/\r?\n/).filter(Boolean)
  if (lines.length >= 2) {
    const firstLine = lines[0]
    const commaCount = (firstLine.match(/,/g) || []).length
    const tabCount = (firstLine.match(/\t/g) || []).length
    if (commaCount >= 1 || tabCount >= 1) {
      const delim = commaCount >= tabCount ? ',' : '\t'
      const colCount = firstLine.split(delim).length
      if (colCount >= 2 && lines.slice(1, 4).every(line => line.split(delim).length === colCount)) {
        return 'data'
      }
    }
  }

  // Check for Code block
  if (raw.includes('```')) return 'code'

  // Check for Markdown
  if (
    raw.startsWith('# ') ||
    raw.includes('\n# ') ||
    raw.includes('\n## ') ||
    raw.includes('\n- ') ||
    raw.includes('\n* ') ||
    raw.includes('**') ||
    raw.includes('|---|')
  ) {
    return 'markdown'
  }

  return 'text'
}
