import { useState, useMemo } from 'react'
import { parseDataContent, computeColumnStats, type ParsedTableData } from '../../lib/showcase/data-parser'
import { Icon } from '../ui'

interface DataViewerProps {
  content: string
  sourcePath?: string | null
}

type TabType = 'table' | 'chart' | 'raw'
type SortDirection = 'asc' | 'desc' | null
type ChartType = 'bar' | 'line'

export default function DataViewer({ content, sourcePath }: DataViewerProps) {
  const [activeTab, setActiveTab] = useState<TabType>('table')
  const [searchQuery, setSearchQuery] = useState<string>('')
  const [sortColumn, setSortColumn] = useState<string | null>(null)
  const [sortDirection, setSortDirection] = useState<SortDirection>(null)
  const [pageSize, setPageSize] = useState<number>(25)
  const [currentPage, setCurrentPage] = useState<number>(1)
  const [copied, setCopied] = useState<boolean>(false)

  // Chart configuration state
  const [chartType, setChartType] = useState<ChartType>('bar')
  const [metricCol, setMetricCol] = useState<string>('')
  const [labelCol, setLabelCol] = useState<string>('')

  const data: ParsedTableData | null = useMemo(() => {
    return parseDataContent(content)
  }, [content])

  // Initialize chart columns when data arrives
  const availableMetrics = data?.numericColumns || []
  const availableLabels = data?.headers || []

  const activeMetric = metricCol || availableMetrics[0] || ''
  const activeLabel = labelCol || availableLabels.find(h => !availableMetrics.includes(h)) || availableLabels[0] || ''

  // Filtered & Sorted rows
  const filteredRows = useMemo(() => {
    if (!data) return []
    let list = data.rows

    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase().trim()
      list = list.filter(row =>
        Object.values(row).some(val =>
          val !== null && val !== undefined && String(val).toLowerCase().includes(q)
        )
      )
    }

    if (sortColumn && sortDirection) {
      list = [...list].sort((a, b) => {
        const valA = a[sortColumn]
        const valB = b[sortColumn]
        if (valA === valB) return 0
        if (valA === null || valA === undefined) return 1
        if (valB === null || valB === undefined) return -1
        if (typeof valA === 'number' && typeof valB === 'number') {
          return sortDirection === 'asc' ? valA - valB : valB - valA
        }
        return sortDirection === 'asc'
          ? String(valA).localeCompare(String(valB))
          : String(valB).localeCompare(String(valA))
      })
    }

    return list
  }, [data, searchQuery, sortColumn, sortDirection])

  // Pagination
  const totalPages = pageSize === 0 ? 1 : Math.ceil(filteredRows.length / (pageSize || 1))
  const paginatedRows = useMemo(() => {
    if (pageSize === 0) return filteredRows
    const start = (currentPage - 1) * pageSize
    return filteredRows.slice(start, start + pageSize)
  }, [filteredRows, currentPage, pageSize])

  const handleSort = (col: string) => {
    if (sortColumn === col) {
      if (sortDirection === 'asc') setSortDirection('desc')
      else if (sortDirection === 'desc') {
        setSortColumn(null)
        setSortDirection(null)
      }
    } else {
      setSortColumn(col)
      setSortDirection('asc')
    }
  }

  const handleCopyRaw = async () => {
    try {
      await navigator.clipboard.writeText(content)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {}
  }

  // Calculate metrics stats for chart tab
  const stats = useMemo(() => {
    if (!data || !activeMetric) return null
    return computeColumnStats(data.rows, activeMetric)
  }, [data, activeMetric])

  if (!data) {
    return (
      <div className="showcase-raw-fallback">
        <div className="showcase-media-subbar">
          <span className="showcase-badge">Data (Raw)</span>
          {sourcePath && <span className="showcase-path-label">{sourcePath}</span>}
          <button type="button" className="actionbtn secondary small" onClick={handleCopyRaw}>
            {copied ? 'Copied!' : 'Copy Data'}
          </button>
        </div>
        <pre className="showcase-code-block selectable">{content}</pre>
      </div>
    )
  }

  return (
    <div className="showcase-data-viewer">
      <div className="showcase-media-subbar">
        <div className="showcase-tab-group">
          <button
            type="button"
            className={`showcase-tab ${activeTab === 'table' ? 'active' : ''}`}
            onClick={() => setActiveTab('table')}
          >
            <span className="tab-icon">▦</span>
            <span>Table ({data.summary.totalRows})</span>
          </button>
          {availableMetrics.length > 0 && (
            <button
              type="button"
              className={`showcase-tab ${activeTab === 'chart' ? 'active' : ''}`}
              onClick={() => setActiveTab('chart')}
            >
              <span className="tab-icon">☱</span>
              <span>Charts</span>
            </button>
          )}
          <button
            type="button"
            className={`showcase-tab ${activeTab === 'raw' ? 'active' : ''}`}
            onClick={() => setActiveTab('raw')}
          >
            <span className="tab-icon">{`{ }`}</span>
            <span>Raw</span>
          </button>
        </div>

        <div className="showcase-subbar-actions">
          {sourcePath && <span className="showcase-path-label" title={sourcePath}>{sourcePath}</span>}
          <button
            type="button"
            className="actionbtn secondary small"
            onClick={handleCopyRaw}
            title="Copy content to clipboard"
          >
            {copied ? 'Copied!' : 'Copy'}
          </button>
        </div>
      </div>

      {activeTab === 'table' && (
        <div className="showcase-table-container">
          <div className="showcase-table-controls">
            <div className="showcase-search-box">
              <span className="search-icon">🔍</span>
              <input
                type="text"
                placeholder="Search rows..."
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value)
                  setCurrentPage(1)
                }}
                className="showcase-search-input"
              />
              {searchQuery && (
                <button type="button" className="clearbtn" onClick={() => setSearchQuery('')}>✕</button>
              )}
            </div>

            <div className="showcase-pagination-meta">
              <span className="row-count">
                {filteredRows.length} {filteredRows.length === 1 ? 'row' : 'rows'}
                {searchQuery ? ` (filtered from ${data.summary.totalRows})` : ''}
              </span>
              <select
                value={pageSize}
                onChange={(e) => {
                  setPageSize(Number(e.target.value))
                  setCurrentPage(1)
                }}
                className="showcase-select"
              >
                <option value={10}>10 / page</option>
                <option value={25}>25 / page</option>
                <option value={50}>50 / page</option>
                <option value={100}>100 / page</option>
                <option value={0}>All rows</option>
              </select>
            </div>
          </div>

          <div className="showcase-table-scroll scrollarea">
            <table className="showcase-grid-table">
              <thead>
                <tr>
                  <th className="row-num-col">#</th>
                  {data.headers.map((h) => {
                    const isSorted = sortColumn === h
                    const isNumeric = data.numericColumns.includes(h)
                    return (
                      <th
                        key={h}
                        className={`sortable-col ${isNumeric ? 'numeric' : ''}`}
                        onClick={() => handleSort(h)}
                        title={`Sort by ${h}`}
                      >
                        <div className="col-header-content">
                          <span>{h}</span>
                          <span className={`sort-arrow ${isSorted ? 'active' : ''}`}>
                            {isSorted ? (sortDirection === 'asc' ? ' ▲' : ' ▼') : ' ⇅'}
                          </span>
                        </div>
                      </th>
                    )
                  })}
                </tr>
              </thead>
              <tbody>
                {paginatedRows.length === 0 ? (
                  <tr>
                    <td colSpan={data.headers.length + 1} className="empty-message">
                      No matching records found.
                    </td>
                  </tr>
                ) : (
                  paginatedRows.map((row, idx) => {
                    const rowNumber = pageSize === 0 ? idx + 1 : (currentPage - 1) * pageSize + idx + 1
                    return (
                      <tr key={idx} className="table-row">
                        <td className="row-num-cell">{rowNumber}</td>
                        {data.headers.map((h) => {
                          const val = row[h]
                          const isNumeric = data.numericColumns.includes(h)
                          const isBool = typeof val === 'boolean'
                          return (
                            <td key={h} className={`data-cell ${isNumeric ? 'numeric' : ''}`}>
                              {isBool ? (
                                <span className={`bool-badge ${val ? 'true' : 'false'}`}>
                                  {val ? 'TRUE' : 'FALSE'}
                                </span>
                              ) : val === null || val === undefined ? (
                                <span className="null-val">—</span>
                              ) : (
                                String(val)
                              )}
                            </td>
                          )
                        })}
                      </tr>
                    )
                  })
                )}
              </tbody>
            </table>
          </div>

          {totalPages > 1 && (
            <div className="showcase-pagination-bar">
              <button
                type="button"
                className="iconbtn"
                disabled={currentPage <= 1}
                onClick={() => setCurrentPage((p) => Math.max(p - 1, 1))}
              >
                ◀
              </button>
              <span className="page-indicator">
                Page {currentPage} of {totalPages}
              </span>
              <button
                type="button"
                className="iconbtn"
                disabled={currentPage >= totalPages}
                onClick={() => setCurrentPage((p) => Math.min(p + 1, totalPages))}
              >
                ▶
              </button>
            </div>
          )}
        </div>
      )}

      {activeTab === 'chart' && (
        <div className="showcase-chart-container scrollarea">
          <div className="showcase-chart-controls">
            <div className="control-group">
              <label>Metric (Y axis):</label>
              <select
                value={activeMetric}
                onChange={(e) => setMetricCol(e.target.value)}
                className="showcase-select"
              >
                {availableMetrics.map((col) => (
                  <option key={col} value={col}>{col}</option>
                ))}
              </select>
            </div>

            <div className="control-group">
              <label>Label (X axis):</label>
              <select
                value={activeLabel}
                onChange={(e) => setLabelCol(e.target.value)}
                className="showcase-select"
              >
                {availableLabels.map((col) => (
                  <option key={col} value={col}>{col}</option>
                ))}
              </select>
            </div>

            <div className="control-group">
              <label>Type:</label>
              <div className="btn-toggle">
                <button
                  type="button"
                  className={`toggle-btn ${chartType === 'bar' ? 'active' : ''}`}
                  onClick={() => setChartType('bar')}
                >
                  Bars
                </button>
                <button
                  type="button"
                  className={`toggle-btn ${chartType === 'line' ? 'active' : ''}`}
                  onClick={() => setChartType('line')}
                >
                  Line
                </button>
              </div>
            </div>
          </div>

          {stats && (
            <div className="showcase-stats-deck">
              <div className="stat-card">
                <span className="stat-label">Total Sum</span>
                <span className="stat-val">{stats.sum.toLocaleString()}</span>
              </div>
              <div className="stat-card">
                <span className="stat-label">Average</span>
                <span className="stat-val">{stats.avg.toLocaleString()}</span>
              </div>
              <div className="stat-card">
                <span className="stat-label">Minimum</span>
                <span className="stat-val">{stats.min.toLocaleString()}</span>
              </div>
              <div className="stat-card">
                <span className="stat-label">Maximum</span>
                <span className="stat-val">{stats.max.toLocaleString()}</span>
              </div>
              <div className="stat-card">
                <span className="stat-label">Data Points</span>
                <span className="stat-val">{stats.count}</span>
              </div>
            </div>
          )}

          <div className="showcase-svg-chart-wrapper">
            <SvgChart
              rows={data.rows}
              labelCol={activeLabel}
              metricCol={activeMetric}
              type={chartType}
              maxVal={stats?.max || 1}
              minVal={stats?.min || 0}
            />
          </div>
        </div>
      )}

      {activeTab === 'raw' && (
        <div className="showcase-raw-view scrollarea">
          <pre className="showcase-code-block selectable">{content}</pre>
        </div>
      )}
    </div>
  )
}

interface SvgChartProps {
  rows: Array<Record<string, any>>
  labelCol: string
  metricCol: string
  type: ChartType
  maxVal: number
  minVal: number
}

function SvgChart({ rows, labelCol, metricCol, type, maxVal, minVal }: SvgChartProps) {
  // Take up to 40 items for readability
  const chartPoints = useMemo(() => {
    return rows.slice(0, 40).map((r, i) => {
      const rawVal = r[metricCol]
      const num = typeof rawVal === 'number' ? rawVal : Number(rawVal) || 0
      const label = r[labelCol] !== undefined && r[labelCol] !== null ? String(r[labelCol]) : `Row ${i + 1}`
      return { label, value: num }
    })
  }, [rows, labelCol, metricCol])

  const chartHeight = 240
  const chartWidth = Math.max(chartPoints.length * 48, 560)
  const padding = { top: 20, right: 30, bottom: 50, left: 60 }

  const effectiveMax = maxVal === minVal ? maxVal + 1 : maxVal
  const effectiveMin = Math.min(minVal, 0)
  const range = effectiveMax - effectiveMin || 1

  const getY = (val: number) => {
    const fraction = (val - effectiveMin) / range
    return chartHeight - padding.bottom - fraction * (chartHeight - padding.top - padding.bottom)
  }

  const getX = (index: number) => {
    const availableWidth = chartWidth - padding.left - padding.right
    const step = availableWidth / (chartPoints.length || 1)
    return padding.left + index * step + step / 2
  }

  const linePath = useMemo(() => {
    if (chartPoints.length === 0) return ''
    return chartPoints
      .map((p, i) => `${i === 0 ? 'M' : 'L'} ${getX(i)} ${getY(p.value)}`)
      .join(' ')
  }, [chartPoints])

  return (
    <div className="svg-scroll-container scrollarea">
      <svg
        width={chartWidth}
        height={chartHeight}
        className="showcase-svg-chart"
      >
        {/* Horizontal gridlines */}
        {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
          const val = effectiveMin + frac * range
          const y = getY(val)
          return (
            <g key={frac} className="grid-group">
              <line
                x1={padding.left}
                y1={y}
                x2={chartWidth - padding.right}
                y2={y}
                className="grid-line"
              />
              <text x={padding.left - 8} y={y + 4} className="axis-label" textAnchor="end">
                {Math.round(val).toLocaleString()}
              </text>
            </g>
          )
        })}

        {/* Bar chart items */}
        {type === 'bar' &&
          chartPoints.map((p, i) => {
            const x = getX(i)
            const y = getY(Math.max(p.value, 0))
            const zeroY = getY(0)
            const height = Math.max(Math.abs(zeroY - y), 2)
            const barWidth = Math.min(32, (chartWidth - padding.left - padding.right) / chartPoints.length - 8)

            return (
              <g key={i} className="bar-group">
                <rect
                  x={x - barWidth / 2}
                  y={p.value >= 0 ? y : zeroY}
                  width={barWidth}
                  height={height}
                  className="chart-bar"
                  rx={3}
                >
                  <title>{`${p.label}: ${p.value.toLocaleString()}`}</title>
                </rect>
                <text
                  x={x}
                  y={chartHeight - padding.bottom + 16}
                  className="bar-label"
                  textAnchor="middle"
                  transform={`rotate(-25, ${x}, ${chartHeight - padding.bottom + 16})`}
                >
                  {p.label.length > 12 ? `${p.label.slice(0, 10)}…` : p.label}
                </text>
              </g>
            )
          })}

        {/* Line chart items */}
        {type === 'line' && (
          <g className="line-chart-group">
            <path d={linePath} className="chart-line" />
            {chartPoints.map((p, i) => {
              const x = getX(i)
              const y = getY(p.value)
              return (
                <g key={i} className="point-group">
                  <circle cx={x} cy={y} r={4} className="chart-point">
                    <title>{`${p.label}: ${p.value.toLocaleString()}`}</title>
                  </circle>
                  <text
                    x={x}
                    y={chartHeight - padding.bottom + 16}
                    className="bar-label"
                    textAnchor="middle"
                    transform={`rotate(-25, ${x}, ${chartHeight - padding.bottom + 16})`}
                  >
                    {p.label.length > 12 ? `${p.label.slice(0, 10)}…` : p.label}
                  </text>
                </g>
              )
            })}
          </g>
        )}
      </svg>
    </div>
  )
}
