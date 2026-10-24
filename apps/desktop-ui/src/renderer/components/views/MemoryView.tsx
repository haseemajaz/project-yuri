import { useCallback, useEffect, useMemo, useState } from 'react'
import { searchNodes, useMemoryGraphStore, visibleGraph, type GraphNodeType } from '../../stores/memoryGraph'
import { useVaultStore } from '../../stores/vault'
import { useConnectionStore } from '../../stores/connection'
import Markdown from '../ui/Markdown'
import SidePanel from '../ui/SidePanel'
import MemoryGraphCanvas, { webglAvailable } from './MemoryGraphCanvas'

const TYPE_LABEL: Record<GraphNodeType, string> = {
  yuri: 'Yuri', project: 'Projects', note: 'Her notes', 'user-note': 'Your notes', person: 'People',
  conversation: 'Conversations', fact: 'Facts', preference: 'Preferences', task: 'Tasks',
}

/** Everything Yuri remembers, as a graph you can fly through (or a list). Click
 *  anything to read it; her own notes and memories can be forgotten from here. */
export default function MemoryView({ onSend, onRetry }: {
  onSend: (msg: Record<string, unknown>) => void
  /** Reopen the daemon link now — offered when it is down. Voice is not needed. */
  onRetry: () => void
}) {
  const { graph, stale, selectedId, details, filters, mode } = useMemoryGraphStore()
  // Memory is read over the daemon link, which is up whether or not voice is on.
  // A request sent while it is down is dropped, so fetch once it is up — and
  // again whenever it reopens, or the view would wait forever.
  const link = useConnectionStore((s) => s.link)
  const connected = link === 'up'
  const { select, setFilters, setMode } = useMemoryGraphStore.getState()
  const obsidian = useVaultStore((s) => s.settings?.roots.mode === 'obsidian')
  const [focusId, setFocusId] = useState<string | null>(null)
  const [confirmForget, setConfirmForget] = useState(false)
  const canWebgl = useMemo(webglAvailable, [])

  useEffect(() => {
    if (stale && connected) onSend({ type: 'get_memory_graph', includeWholeVault: filters.wholeVault })
  }, [stale, connected, filters.wholeVault, onSend])
  useEffect(() => { useMemoryGraphStore.getState().markStale() }, [filters.wholeVault])
  useEffect(() => {
    if (selectedId && !details[selectedId]) onSend({ type: 'get_memory_node', id: selectedId })
  }, [selectedId, details, onSend])

  const open = useCallback((id: string) => { select(id); setFocusId(id); setConfirmForget(false) }, [select])
  const shown = useMemo(() => (graph ? visibleGraph(graph, filters) : null), [graph, filters])
  const projects = useMemo(() => graph?.nodes.filter((n) => n.type === 'project') ?? [], [graph])
  const matches = useMemo(() => (graph ? searchNodes(graph.nodes, filters.query) : []), [graph, filters.query])
  const matchIds = useMemo(() => new Set(filters.query.trim() ? matches.map((m) => m.id) : []), [matches, filters.query])
  const detail = selectedId ? details[selectedId] : undefined
  const yuri = (window as any).yuri
  const effectiveMode = canWebgl ? mode : 'list'

  return (
    <div className="memview">
      <div className="memtools">
        <h2 className="viewtitle">Memory</h2>
        <div className="memsearch">
          <input type="search" placeholder="Find a memory…" value={filters.query} onChange={(e) => setFilters({ query: e.target.value })}
            onKeyDown={(e) => { if (e.key === 'Enter' && matches[0]) open(matches[0].id) }} />
          {matches.length > 0 && (
            <ul className="memsearch-results">
              {matches.map((m) => <li key={m.id}><button type="button" onClick={() => open(m.id)}>{m.label} <span>{TYPE_LABEL[m.type]}</span></button></li>)}
            </ul>
          )}
        </div>
        <div className="chips">
          <button type="button" className="chip" data-on={!filters.project} onClick={() => setFilters({ project: null })}>All</button>
          {projects.map((p) => (
            <button key={p.id} type="button" className="chip" data-on={filters.project === p.project} onClick={() => setFilters({ project: p.project ?? null })}>{p.label}</button>
          ))}
        </div>
        <div className="chips">
          {(Object.keys(TYPE_LABEL) as GraphNodeType[]).filter((t) => t !== 'yuri' && (t !== 'user-note' || obsidian)).map((t) => (
            <button key={t} type="button" className="chip" data-on={!filters.hidden.includes(t)}
              onClick={() => setFilters({ hidden: filters.hidden.includes(t) ? filters.hidden.filter((x) => x !== t) : [...filters.hidden, t] })}>{TYPE_LABEL[t]}</button>
          ))}
          {obsidian && <button type="button" className="chip" data-on={filters.wholeVault} onClick={() => setFilters({ wholeVault: !filters.wholeVault })}>Whole vault</button>}
          {canWebgl && <button type="button" className="chip" onClick={() => setMode(mode === 'graph' ? 'list' : 'graph')}>{mode === 'graph' ? 'List' : 'Graph'}</button>}
        </div>
      </div>

      {/* Graph and reader side by side: the panel takes its own column so the
          canvas resizes beside it instead of being covered by it. */}
      <div className="membody">
      <div className="memstage">
      {!shown ? (
        link !== 'down' ? (
          <div className="memstate" role="status" aria-live="polite">
            <span className="memstate-dots" aria-hidden="true"><i /><i /><i /><i /><i /></span>
            <p className="memstate-title">Gathering her memory…</p>
            <p className="memstate-sub">Projects, notes, people and conversations</p>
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
        )
        : effectiveMode === 'graph' ? <MemoryGraphCanvas graph={shown} focusId={focusId} onSelect={open} selectedId={selectedId ?? undefined} matches={matchIds} />
          : (
            <ul className="memlist scrollarea">
              {[...shown.nodes].filter((n) => n.type !== 'yuri').sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0)).map((n) => (
                <li key={n.id}><button type="button" onClick={() => open(n.id)}><span className="memlist-type">{TYPE_LABEL[n.type]}</span>{n.label}</button></li>
              ))}
            </ul>
          )}
      </div>

      <SidePanel
        open={!!selectedId}
        onClose={() => select(null)}
        title={detail?.title ?? 'Loading…'}
        badge={detail ? TYPE_LABEL[detail.meta.type as GraphNodeType] ?? detail.meta.type : undefined}
        subtitle={detail?.meta.updated ? `Updated ${new Date(detail.meta.updated).toLocaleString()}${detail.meta.project ? ` · ${detail.meta.project}` : ''}` : detail?.meta.project}
        actions={detail && (
          <>
            {detail.meta.obsidianUri && <button type="button" className="chip" onClick={() => yuri?.openExternalUri?.(detail.meta.obsidianUri)}>Open in Obsidian</button>}
            {detail.meta.path && <button type="button" className="chip" onClick={() => yuri?.openMemoryPath?.(detail.meta.path)}>Open in editor</button>}
            {detail.meta.editable && !confirmForget && <button type="button" className="chip danger" onClick={() => setConfirmForget(true)}>Forget</button>}
            {confirmForget && (
              <>
                <span className="viewsub">Forget this for good?</span>
                <button type="button" className="chip danger" onClick={() => { onSend({ type: 'forget_memory_node', id: detail.id }); select(null); setConfirmForget(false) }}>Forget</button>
                <button type="button" className="chip" onClick={() => setConfirmForget(false)}>Keep</button>
              </>
            )}
          </>
        )}
      >
        {detail ? <Markdown source={detail.markdown || '_Empty._'} onWikilink={(t) => { const id = detail.meta.links[t]; if (id) open(id) }} /> : null}
      </SidePanel>
      </div>
    </div>
  )
}
