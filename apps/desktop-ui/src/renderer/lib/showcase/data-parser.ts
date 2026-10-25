export interface ParsedTableData {
  headers: string[]
  rows: Array<Record<string, any>>
  numericColumns: string[]
  summary: {
    totalRows: number
    totalColumns: number
  }
}

export interface ColumnStats {
  min: number
  max: number
  avg: number
  sum: number
  count: number
}

/**
 * Split CSV line handling quotes properly: e.g. "Acme, Inc.",123,"foo"
 */
function parseCsvLine(line: string, delim = ','): string[] {
  const result: string[] = []
  let current = ''
  let inQuotes = false

  for (let i = 0; i < line.length; i++) {
    const char = line[i]
    if (char === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"'
        i++
      } else {
        inQuotes = !inQuotes
      }
    } else if (char === delim && !inQuotes) {
      result.push(current.trim())
      current = ''
    } else {
      current += char
    }
  }
  result.push(current.trim())
  return result
}

function parseValue(val: string): any {
  const trimmed = val.trim()
  if (trimmed === '') return null
  if (trimmed.toLowerCase() === 'true') return true
  if (trimmed.toLowerCase() === 'false') return false
  const num = Number(trimmed)
  if (!isNaN(num) && isFinite(num) && trimmed !== '') return num
  return trimmed
}

export function parseDataContent(raw: string): ParsedTableData | null {
  const content = (raw || '').trim()
  if (!content) return null

  // 1. Try parsing JSON
  if (content.startsWith('[') || content.startsWith('{')) {
    try {
      const parsed = JSON.parse(content)

      // Array of objects
      if (Array.isArray(parsed) && parsed.length > 0 && typeof parsed[0] === 'object' && parsed[0] !== null) {
        const headerSet = new Set<string>()
        parsed.forEach(item => {
          if (item && typeof item === 'object') {
            Object.keys(item).forEach(k => headerSet.add(k))
          }
        })
        const headers = Array.from(headerSet)
        const rows = parsed.map(item => {
          const row: Record<string, any> = {}
          headers.forEach(h => {
            row[h] = item ? item[h] : null
          })
          return row
        })
        const numericColumns = findNumericColumns(headers, rows)
        return {
          headers,
          rows,
          numericColumns,
          summary: { totalRows: rows.length, totalColumns: headers.length }
        }
      }

      // Flat object key-value
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        const headers = ['Key', 'Value']
        const rows = Object.entries(parsed).map(([k, v]) => ({
          Key: k,
          Value: typeof v === 'object' ? JSON.stringify(v) : v,
        }))
        const numericColumns = findNumericColumns(headers, rows)
        return {
          headers,
          rows,
          numericColumns,
          summary: { totalRows: rows.length, totalColumns: 2 }
        }
      }
    } catch {}
  }

  // 2. Try parsing CSV or TSV
  const lines = content.split(/\r?\n/).filter(line => line.trim().length > 0)
  if (lines.length >= 2) {
    const firstLine = lines[0]
    const commaCount = (firstLine.match(/,/g) || []).length
    const tabCount = (firstLine.match(/\t/g) || []).length
    const semicolonCount = (firstLine.match(/;/g) || []).length

    let delim = ','
    if (tabCount > commaCount && tabCount >= semicolonCount) delim = '\t'
    else if (semicolonCount > commaCount && semicolonCount > tabCount) delim = ';'

    const rawHeaders = parseCsvLine(firstLine, delim)
    if (rawHeaders.length >= 2) {
      const headers = rawHeaders.map((h, i) => h.replace(/^["']|["']$/g, '').trim() || `Col_${i + 1}`)
      const rows: Array<Record<string, any>> = []

      for (let i = 1; i < lines.length; i++) {
        const values = parseCsvLine(lines[i], delim)
        if (values.length === 0 || (values.length === 1 && values[0] === '')) continue
        const row: Record<string, any> = {}
        headers.forEach((h, colIdx) => {
          row[h] = colIdx < values.length ? parseValue(values[colIdx].replace(/^["']|["']$/g, '')) : null
        })
        rows.push(row)
      }

      if (rows.length > 0) {
        const numericColumns = findNumericColumns(headers, rows)
        return {
          headers,
          rows,
          numericColumns,
          summary: { totalRows: rows.length, totalColumns: headers.length }
        }
      }
    }
  }

  return null
}

function findNumericColumns(headers: string[], rows: Array<Record<string, any>>): string[] {
  return headers.filter(header => {
    let numCount = 0
    let validCount = 0
    for (const row of rows) {
      const val = row[header]
      if (val !== null && val !== undefined && val !== '') {
        validCount++
        if (typeof val === 'number' && !isNaN(val)) {
          numCount++
        }
      }
    }
    return validCount > 0 && numCount / validCount >= 0.7
  })
}

export function computeColumnStats(rows: Array<Record<string, any>>, column: string): ColumnStats {
  let min = Infinity
  let max = -Infinity
  let sum = 0
  let count = 0

  for (const row of rows) {
    const val = row[column]
    if (typeof val === 'number' && !isNaN(val)) {
      min = Math.min(min, val)
      max = Math.max(max, val)
      sum += val
      count++
    }
  }

  return {
    min: count > 0 ? min : 0,
    max: count > 0 ? max : 0,
    avg: count > 0 ? Number((sum / count).toFixed(2)) : 0,
    sum: Number(sum.toFixed(2)),
    count,
  }
}
