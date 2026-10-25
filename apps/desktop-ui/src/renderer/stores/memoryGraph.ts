import { create } from 'zustand'

/** Mirrors apps/daemon/src/memory-graph/graph.ts (the renderer does not import daemon code). */
export type GraphNodeType = 'yuri' | 'project' | 'note' | 'user-note' | 'person' | 'conversation' | 'fact' | 'preference' | 'task' | 'skill' | 'tip'
export interface GraphNode { id: string; type: GraphNodeType; label: string; project?: string; weight: number; updatedAt?: number }
export interface GraphLink { source: string; target: string; kind: 'owns' | 'wikilink' | 'about' | 'similar' }
export interface MemoryGraph { nodes: GraphNode[]; links: GraphLink[] }

export interface MemoryNodeDetail {
  id: string
  title: string
  markdown: string
  meta: {
    type: string; project?: string; path?: string; updated?: number; sources?: string | string[]
    obsidianUri?: string; editable: boolean; links: Record<string, string>
    harness?: { version?: string; runId?: string; attempts?: number }
  }
}

export interface GraphFilters { project: string | null; hidden: GraphNodeType[]; wholeVault: boolean; query: string }

interface MemoryGraphState {
  graph: MemoryGraph | null
  /** The daemon said something changed; refetch when the view is open. */
  stale: boolean
  selectedId: string | null
  details: Record<string, MemoryNodeDetail>
  filters: GraphFilters
  stats: { memories: number; notes: number }
  mode: 'graph' | 'list'
  setGraph: (g: MemoryGraph) => void
  markStale: () => void
  select: (id: string | null) => void
  setDetail: (d: MemoryNodeDetail) => void
  setFilters: (f: Partial<GraphFilters>) => void
  setStats: (s: { memories: number; notes: number }) => void
  setMode: (m: 'graph' | 'list') => void
}

export const useMemoryGraphStore = create<MemoryGraphState>((set) => ({
  graph: null,
  stale: true,
  selectedId: null,
  details: {},
  filters: { project: null, hidden: [], wholeVault: false, query: '' },
  stats: { memories: 0, notes: 0 },
  mode: 'graph',
  setGraph: (graph) => set({ graph, stale: false }),
  markStale: () => set({ stale: true, details: {} }),
  select: (selectedId) => set({ selectedId }),
  setDetail: (d) => set((s) => ({ details: { ...s.details, [d.id]: d } })),
  setFilters: (f) => set((s) => ({ filters: { ...s.filters, ...f } })),
  setStats: (stats) => set({ stats }),
  setMode: (mode) => set({ mode }),
}))

const endId = (e: string | { id: string }) => (typeof e === 'string' ? e : e.id)

/** The nodes/links to draw for the current filters. Links may hold node objects
 *  after 3d-force-graph mutates them, so ends are read either way. */
export function visibleGraph(g: MemoryGraph, f: GraphFilters): MemoryGraph {
  let nodes = g.nodes.filter((n) => !f.hidden.includes(n.type))
  if (f.project) {
    const inProject = new Set(nodes.filter((n) => n.project === f.project || n.id === `project:${f.project}`).map((n) => n.id))
    for (const l of g.links) {
      const s = endId(l.source as any), t = endId(l.target as any)
      if (inProject.has(s) && l.kind !== 'owns') inProject.add(t)
      if (inProject.has(t) && l.kind === 'about') inProject.add(s)
    }
    inProject.add('yuri')
    nodes = nodes.filter((n) => inProject.has(n.id))
  }
  const keep = new Set(nodes.map((n) => n.id))
  return { nodes, links: g.links.filter((l) => keep.has(endId(l.source as any)) && keep.has(endId(l.target as any))) }
}

export function searchNodes(nodes: GraphNode[], query: string, limit = 8): GraphNode[] {
  const q = query.trim().toLowerCase()
  if (!q) return []
  return nodes
    .map((n) => ({ n, i: n.label.toLowerCase().indexOf(q) }))
    .filter((x) => x.i !== -1)
    .sort((a, b) => a.i - b.i || b.n.weight - a.n.weight)
    .slice(0, limit)
    .map((x) => x.n)
}
