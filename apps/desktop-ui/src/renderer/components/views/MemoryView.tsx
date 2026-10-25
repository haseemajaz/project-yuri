import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { searchNodes, useMemoryGraphStore, visibleGraph, type GraphNodeType } from '../../stores/memoryGraph'
import { useVaultStore } from '../../stores/vault'
import { useConnectionStore } from '../../stores/connection'
import Markdown from '../ui/Markdown'
import MemoryGraphCanvas, { webglAvailable } from './MemoryGraphCanvas'

const TYPE_LABEL: Record<GraphNodeType, string> = {
  yuri: 'Yuri',
  project: 'Projects',
  note: 'Her notes',
  'user-note': 'Your notes',
  person: 'People',
  conversation: 'Conversations',
  fact: 'Facts',
  preference: 'Preferences',
  task: 'Tasks',
  skill: 'Skills',
  tip: 'Tips',
}

const TYPE_DOT_COLOR: Partial<Record<GraphNodeType, string>> = {
  yuri: 'var(--acc)',
  skill: 'var(--plan)',
  tip: 'var(--good)',
  project: 'var(--plan)',
  note: 'var(--good)',
  'user-note': 'var(--mut)',
  fact: 'var(--ink)',
  preference: 'var(--danger)',
  person: 'var(--warn)',
  conversation: 'var(--dim)',
}

/** Redesigned Memory page: Floating Command Deck with fullscreen 3D graph,
 *  floating top command island, floating bottom filter capsule, and floating
 *  glassmorphic inspector overlay with Harness provenance. */
export default function MemoryView({ onSend, onRetry }: {
  onSend: (msg: Record<string, unknown>) => void
  /** Reopen the daemon link now — offered when it is down. Voice is not needed. */
  onRetry: () => void
}) {
  const { graph, stale, selectedId, details, filters, mode } = useMemoryGraphStore()
  const link = useConnectionStore((s) => s.link)
  const connected = link === 'up'
  const { select, setFilters, setMode } = useMemoryGraphStore.getState()
  const obsidian = useVaultStore((s) => s.settings?.roots.mode === 'obsidian')
  const [focusId, setFocusId] = useState<string | null>(null)
  const [confirmForget, setConfirmForget] = useState(false)
  const [showLegend, setShowLegend] = useState(true)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const canWebgl = useMemo(webglAvailable, [])

  useEffect(() => {
    if (stale && connected) onSend({ type: 'get_memory_graph', includeWholeVault: filters.wholeVault })
  }, [stale, connected, filters.wholeVault, onSend])
  useEffect(() => { useMemoryGraphStore.getState().markStale() }, [filters.wholeVault])
  useEffect(() => {
    if (selectedId && !details[selectedId]) onSend({ type: 'get_memory_node', id: selectedId })
  }, [selectedId, details, onSend])

  // Global keyboard shortcuts: '/' or '⌘K' to focus search, 'Escape' to dismiss inspector
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.key === '/' || ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k')) && document.activeElement !== searchInputRef.current) {
        e.preventDefault()
        searchInputRef.current?.focus()
      } else if (e.key === 'Escape') {
        if (selectedId) {
          select(null)
        } else if (document.activeElement === searchInputRef.current) {
          searchInputRef.current?.blur()
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [selectedId, select])

  const open = useCallback((id: string) => {
    select(id)
    setFocusId(id)
    setConfirmForget(false)
  }, [select])

  const shown = useMemo(() => (graph ? visibleGraph(graph, filters) : null), [graph, filters])
  const projects = useMemo(() => graph?.nodes.filter((n) => n.type === 'project') ?? [], [graph])
  const matches = useMemo(() => (graph ? searchNodes(graph.nodes, filters.query) : []), [graph, filters.query])
  const matchIds = useMemo(() => new Set(filters.query.trim() ? matches.map((m) => m.id) : []), [matches, filters.query])
  const detail = selectedId ? details[selectedId] : undefined
  const yuri = (window as any).yuri
  const effectiveMode = canWebgl ? mode : 'list'

  // Entity counts by category for the filter pills
  const counts = useMemo(() => {
    const c = { skills: 0, projects: 0, notes: 0, facts: 0, people: 0, convs: 0 }
    if (!graph) return c
    for (const n of graph.nodes) {
      if (n.type === 'skill' || n.type === 'tip') c.skills++
      else if (n.type === 'project') c.projects++
      else if (n.type === 'note' || n.type === 'user-note') c.notes++
      else if (n.type === 'fact' || n.type === 'preference' || n.type === 'task') c.facts++
      else if (n.type === 'person') c.people++
      else if (n.type === 'conversation') c.convs++
    }
    return c
  }, [graph])

  const hasHarness = counts.skills > 0

  const toggleHiddenGroup = (types: GraphNodeType[]) => {
    const isCurrentlyHidden = types.every((t) => filters.hidden.includes(t))
    if (isCurrentlyHidden) {
      setFilters({ hidden: filters.hidden.filter((t) => !types.includes(t)) })
    } else {
      setFilters({ hidden: [...new Set([...filters.hidden, ...types])] })
    }
  }

  const isGroupActive = (types: GraphNodeType[]) => !types.every((t) => filters.hidden.includes(t))

  return (
    <div className="memview">
      {/* 1. TOP FLOATING COMMAND DECK (HEADER + FILTERS STRIP) */}
      <div className="mem-top-deck">
        <div className="mem-floating-top">
          <div className="mem-brand-group">
            <span className="mem-brand-dot" />
            <h2 className="mem-brand-title">Memory</h2>
            <span className="mem-metrics-badge">
              {shown ? `${shown.nodes.length} nodes · ${shown.links.length} links` : 'Scanning…'}
            </span>
            {hasHarness && (
              <span className="mem-harness-badge">
                <span className="mem-harness-dot" />
                Harness Active
              </span>
            )}
          </div>

          {/* Instant Search Bar */}
          <div className="mem-search-box">
            <input
              ref={searchInputRef}
              type="search"
              placeholder="Search memories, skills & notes…"
              value={filters.query}
              onChange={(e) => setFilters({ query: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && matches[0]) {
                  open(matches[0].id)
                  setFilters({ query: '' })
                }
              }}
            />
            <span className="mem-search-kbd">⌘K</span>
            {matches.length > 0 && filters.query.trim() && (
              <ul className="memsearch-results">
                {matches.map((m) => (
                  <li key={m.id}>
                    <button
                      type="button"
                      onClick={() => {
                        open(m.id)
                        setFilters({ query: '' })
                      }}
                    >
                      {m.label} <span>{TYPE_LABEL[m.type]}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* View Mode Toggle */}
          {canWebgl && (
            <div className="mem-viewswitch">
              <button
                type="button"
                className="mem-viewswitch-btn"
                data-active={effectiveMode === 'graph'}
                onClick={() => setMode('graph')}
              >
                3D Graph
              </button>
              <button
                type="button"
                className="mem-viewswitch-btn"
                data-active={effectiveMode === 'list'}
                onClick={() => setMode('list')}
              >
                List
              </button>
            </div>
          )}
        </div>

        {/* Filter Strip directly beneath Header */}
        <div
          className="mem-floating-filters"
          onWheel={(e) => {
            if (e.deltaY !== 0 && e.deltaX === 0) {
              e.currentTarget.scrollLeft += e.deltaY
            }
          }}
        >
          {/* Project Selector Pills */}
          <button
            type="button"
            className="mem-pill"
            data-on={!filters.project}
            onClick={() => setFilters({ project: null })}
          >
            All Projects
          </button>
          {projects.map((p) => (
            <button
              key={p.id}
              type="button"
              className="mem-pill"
              data-on={filters.project === p.project}
              onClick={() => setFilters({ project: p.project ?? null })}
            >
              {p.label}
            </button>
          ))}

          <span className="mem-pill-divider" />

          {/* Entity Category Badges with Live Counts */}
          {counts.skills > 0 && (
            <button
              type="button"
              className="mem-pill"
              data-on={isGroupActive(['skill', 'tip'])}
              onClick={() => toggleHiddenGroup(['skill', 'tip'])}
            >
              <span className="mem-pill-dot" style={{ background: TYPE_DOT_COLOR.skill }} />
              Skills & Tips <span className="mem-pill-count">({counts.skills})</span>
            </button>
          )}

          <button
            type="button"
            className="mem-pill"
            data-on={isGroupActive(['project'])}
            onClick={() => toggleHiddenGroup(['project'])}
          >
            <span className="mem-pill-dot" style={{ background: TYPE_DOT_COLOR.project }} />
            Projects <span className="mem-pill-count">({counts.projects})</span>
          </button>

          <button
            type="button"
            className="mem-pill"
            data-on={isGroupActive(['note', 'user-note'])}
            onClick={() => toggleHiddenGroup(['note', 'user-note'])}
          >
            <span className="mem-pill-dot" style={{ background: TYPE_DOT_COLOR.note }} />
            Notes <span className="mem-pill-count">({counts.notes})</span>
          </button>

          <button
            type="button"
            className="mem-pill"
            data-on={isGroupActive(['fact', 'preference', 'task'])}
            onClick={() => toggleHiddenGroup(['fact', 'preference', 'task'])}
          >
            <span className="mem-pill-dot" style={{ background: TYPE_DOT_COLOR.fact }} />
            Facts <span className="mem-pill-count">({counts.facts})</span>
          </button>

          <button
            type="button"
            className="mem-pill"
            data-on={isGroupActive(['person'])}
            onClick={() => toggleHiddenGroup(['person'])}
          >
            <span className="mem-pill-dot" style={{ background: TYPE_DOT_COLOR.person }} />
            People <span className="mem-pill-count">({counts.people})</span>
          </button>

          <button
            type="button"
            className="mem-pill"
            data-on={isGroupActive(['conversation'])}
            onClick={() => toggleHiddenGroup(['conversation'])}
          >
            <span className="mem-pill-dot" style={{ background: TYPE_DOT_COLOR.conversation }} />
            Chats <span className="mem-pill-count">({counts.convs})</span>
          </button>

          {obsidian && (
            <button
              type="button"
              className="mem-pill"
              data-on={filters.wholeVault}
              onClick={() => setFilters({ wholeVault: !filters.wholeVault })}
            >
              Whole Vault
            </button>
          )}
        </div>
      </div>

      {/* 2. FLOATING LEGEND (Collapsible on Canvas) */}
      {effectiveMode === 'graph' && showLegend && (
        <div className="mem-floating-legend">
          <div className="mem-legend-head">
            <span>Legend</span>
            <button
              type="button"
              style={{ background: 'none', border: 'none', color: 'var(--dim)', cursor: 'pointer', padding: 0 }}
              onClick={() => setShowLegend(false)}
              title="Hide legend"
            >
              ✕
            </button>
          </div>
          <div className="mem-legend-list">
            <div className="mem-legend-item">
              <span className="mem-legend-dot" style={{ background: TYPE_DOT_COLOR.yuri }} />
              <span>Yuri Core</span>
            </div>
            {hasHarness && (
              <div className="mem-legend-item">
                <span className="mem-legend-dot" style={{ background: TYPE_DOT_COLOR.skill }} />
                <span>Skills & Tips</span>
              </div>
            )}
            <div className="mem-legend-item">
              <span className="mem-legend-dot" style={{ background: TYPE_DOT_COLOR.project }} />
              <span>Projects</span>
            </div>
            <div className="mem-legend-item">
              <span className="mem-legend-dot" style={{ background: TYPE_DOT_COLOR.note }} />
              <span>Notes</span>
            </div>
            <div className="mem-legend-item">
              <span className="mem-legend-dot" style={{ background: TYPE_DOT_COLOR.fact }} />
              <span>Facts & Rules</span>
            </div>
            <div className="mem-legend-item">
              <span className="mem-legend-dot" style={{ background: TYPE_DOT_COLOR.person }} />
              <span>People</span>
            </div>
          </div>
        </div>
      )}

      {/* 3. MAIN CANVAS / STAGE */}
      <div className="memstage">
        {!shown ? (
          link !== 'down' ? (
            <div className="memstate" role="status" aria-live="polite">
              <span className="memstate-dots" aria-hidden="true"><i /><i /><i /><i /><i /></span>
              <p className="memstate-title">Gathering her memory…</p>
              <p className="memstate-sub">Projects, notes, people, conversations and harness skills</p>
            </div>
          ) : (
            <div className="memstate">
              <span className="memstate-dots is-idle" aria-hidden="true"><i /><i /><i /><i /><i /></span>
              <p className="memstate-title">Can&apos;t reach Yuri&apos;s daemon</p>
              <p className="memstate-sub">Her memory loads as soon as it is back — it keeps trying on its own.</p>
              <button type="button" className="chip memstate-cta" onClick={onRetry}>Retry</button>
            </div>
          )
        ) : shown.nodes.length <= 1 && !filters.project && filters.hidden.length === 0 ? (
          <div className="memstate">
            <span className="memstate-dots is-idle" aria-hidden="true"><i /><i /><i /><i /><i /></span>
            <p className="memstate-title">Nothing remembered yet</p>
            <p className="memstate-sub">Talk to her, or work on a project together — memories appear here as she keeps them.</p>
          </div>
        ) : effectiveMode === 'graph' ? (
          <MemoryGraphCanvas
            graph={shown}
            focusId={focusId}
            onSelect={open}
            selectedId={selectedId ?? undefined}
            matches={matchIds}
          />
        ) : (
          <div className="mem-list-container scrollarea">
            <table className="memtable mem-table">
              <thead>
                <tr>
                  <th style={{ width: '130px' }}>Type</th>
                  <th>Title / Memory</th>
                  <th style={{ width: '150px' }}>Project</th>
                  <th style={{ width: '130px', textAlign: 'right' }}>Updated</th>
                </tr>
              </thead>
              <tbody>
                {[...shown.nodes]
                  .filter((n) => n.type !== 'yuri')
                  .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
                  .map((n) => (
                    <tr key={n.id} onClick={() => open(n.id)}>
                      <td>
                        <span
                          className="mem-pill"
                          style={{ borderColor: TYPE_DOT_COLOR[n.type], padding: '2px 8px', fontSize: '11px' }}
                        >
                          <span className="mem-pill-dot" style={{ background: TYPE_DOT_COLOR[n.type] }} />
                          {TYPE_LABEL[n.type]}
                        </span>
                      </td>
                      <td style={{ fontWeight: 500 }}>{n.label}</td>
                      <td style={{ color: 'var(--mut)', fontFamily: 'var(--mono)', fontSize: '11.5px' }}>
                        {n.project ?? '—'}
                      </td>
                      <td style={{ color: 'var(--dim)', fontFamily: 'var(--mono)', fontSize: '11px', textAlign: 'right' }}>
                        {n.updatedAt ? new Date(n.updatedAt).toLocaleDateString() : '—'}
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* 4. FLOATING GLASSMORPHIC INSPECTOR OVERLAY */}
      {selectedId && (
        <aside className="mem-floating-inspector" aria-label="Memory details">
          <div className="mem-inspector-head">
            <div className="mem-inspector-meta">
              <div className="mem-inspector-badge-row">
                <span
                  className="mem-inspector-badge"
                  style={{
                    color: TYPE_DOT_COLOR[detail?.meta.type as GraphNodeType] ?? 'var(--ink)',
                    borderColor: TYPE_DOT_COLOR[detail?.meta.type as GraphNodeType] ?? 'var(--line)',
                  }}
                >
                  {detail ? TYPE_LABEL[detail.meta.type as GraphNodeType] ?? detail.meta.type : 'Loading…'}
                </span>
                {detail?.meta.project && (
                  <span className="mem-inspector-proj">· {detail.meta.project}</span>
                )}
              </div>
              <h2 className="mem-inspector-title">{detail?.title ?? 'Loading…'}</h2>
              <p className="mem-inspector-sub">
                {detail?.meta.updated
                  ? `Updated ${new Date(detail.meta.updated).toLocaleString()}`
                  : 'Active knowledge'}
              </p>
            </div>
            <button
              type="button"
              className="mem-inspector-close"
              onClick={() => select(null)}
              title="Close (Esc)"
            >
              ✕
            </button>
          </div>

          {/* Action Button Strip */}
          {detail && (
            <div className="mem-inspector-actions">
              {detail.meta.obsidianUri && (
                <button
                  type="button"
                  className="chip"
                  onClick={() => yuri?.openExternalUri?.(detail.meta.obsidianUri)}
                >
                  Open in Obsidian
                </button>
              )}
              {detail.meta.path && (
                <button
                  type="button"
                  className="chip"
                  onClick={() => yuri?.openMemoryPath?.(detail.meta.path)}
                >
                  Open in editor
                </button>
              )}
              {detail.meta.editable && !confirmForget && (
                <button
                  type="button"
                  className="chip danger"
                  onClick={() => setConfirmForget(true)}
                >
                  Forget
                </button>
              )}
              {confirmForget && (
                <>
                  <span className="viewsub" style={{ fontSize: '11.5px', color: 'var(--danger)' }}>
                    Forget this for good?
                  </span>
                  <button
                    type="button"
                    className="chip danger"
                    onClick={() => {
                      onSend({ type: 'forget_memory_node', id: detail.id })
                      select(null)
                      setConfirmForget(false)
                    }}
                  >
                    Forget
                  </button>
                  <button type="button" className="chip" onClick={() => setConfirmForget(false)}>
                    Keep
                  </button>
                </>
              )}
            </div>
          )}

          {/* Scrollable Inspector Body */}
          <div className="mem-inspector-body custom-scroll">
            {/* Harness Provenance Banner */}
            {(detail?.meta.harness || detail?.meta.type === 'skill' || detail?.meta.type === 'tip') && (
              <div className="mem-harness-card">
                <div className="mem-harness-card-head">
                  <span style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
                    <span className="mem-harness-dot" />
                    Harness Provenance
                  </span>
                  <span style={{ fontFamily: 'var(--mono)', fontSize: '10px', opacity: 0.85 }}>
                    {detail?.meta.harness?.version ?? 'Active Version'}
                  </span>
                </div>
                <p className="mem-harness-card-body">
                  {detail?.meta.type === 'skill'
                    ? 'Active validated skill loaded by the harness layer. Governs agent execution rules.'
                    : detail?.meta.type === 'tip'
                    ? 'Learned tip refined from past runs and stored in harness tips ledger.'
                    : 'This memory was retained and verified through the harness execution pipeline.'}
                </p>
              </div>
            )}

            {/* Markdown Body */}
            {detail ? (
              <Markdown
                source={detail.markdown || '_Empty._'}
                onWikilink={(t) => {
                  const id = detail.meta.links[t]
                  if (id) open(id)
                }}
              />
            ) : null}

            {/* Connected Neighbors / Backlinks */}
            {detail && Object.keys(detail.meta.links).length > 0 && (
              <div className="mem-backlinks-section">
                <h3 className="mem-backlinks-title">Connected Nodes</h3>
                <div className="mem-backlinks-list">
                  {Object.entries(detail.meta.links).map(([name, targetId]) => (
                    <button
                      key={name}
                      type="button"
                      className="mem-backlink-chip"
                      onClick={() => open(targetId)}
                    >
                      <span className="mem-pill-dot" style={{ background: 'var(--plan)' }} />
                      <span>{name}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </aside>
      )}
    </div>
  )
}
