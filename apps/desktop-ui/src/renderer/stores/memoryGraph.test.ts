import { beforeEach, describe, expect, it } from 'vitest'
import { searchNodes, useMemoryGraphStore, visibleGraph, type GraphNode } from './memoryGraph'

const n = (id: string, type: GraphNode['type'], label: string, project?: string): GraphNode => ({ id, type, label, project, weight: 1 })
const graph = {
  nodes: [n('yuri', 'yuri', 'Yuri'), n('project:a', 'project', 'App', 'a'), n('note:x', 'note', 'Conventions', 'a'), n('note:y', 'note', 'Other', 'b'), n('mem:1', 'fact', 'likes tea')],
  links: [
    { source: 'yuri', target: 'project:a', kind: 'owns' as const },
    { source: 'project:a', target: 'note:x', kind: 'owns' as const },
    { source: 'yuri', target: 'mem:1', kind: 'owns' as const },
  ],
}
const filters = { project: null, hidden: [], wholeVault: false, query: '' }

describe('visibleGraph', () => {
  it('focuses a project subgraph (plus yuri) and hides types', () => {
    const v = visibleGraph(graph, { ...filters, project: 'a' })
    expect(v.nodes.map((x) => x.id).sort()).toEqual(['note:x', 'project:a', 'yuri'])
    expect(v.links).toHaveLength(2)
    const h = visibleGraph(graph, { ...filters, hidden: ['fact'] })
    expect(h.nodes.some((x) => x.id === 'mem:1')).toBe(false)
    expect(h.links.some((l) => l.target === 'mem:1')).toBe(false)
  })
})

describe('searchNodes', () => {
  it('matches label words in order, prefix first', () => {
    expect(searchNodes(graph.nodes, 'conv').map((x) => x.id)).toEqual(['note:x'])
    expect(searchNodes(graph.nodes, 'tea').map((x) => x.id)).toEqual(['mem:1'])
    expect(searchNodes(graph.nodes, '')).toEqual([])
  })
})

describe('store', () => {
  beforeEach(() => useMemoryGraphStore.setState({ graph: null, stale: false, selectedId: null, details: {} }))
  it('clears stale on setGraph and drops cached details when the graph changes', () => {
    const s = useMemoryGraphStore.getState()
    s.setDetail({ id: 'note:x', title: 't', markdown: 'm', meta: { type: 'note', editable: true, links: {} } })
    s.markStale()
    expect(useMemoryGraphStore.getState().stale).toBe(true)
    expect(useMemoryGraphStore.getState().details).toEqual({})
    s.setGraph(graph)
    expect(useMemoryGraphStore.getState().stale).toBe(false)
  })
})
