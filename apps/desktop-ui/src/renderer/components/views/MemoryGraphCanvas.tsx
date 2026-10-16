import { useEffect, useRef, useState } from 'react'
import type { ForceGraph3DInstance, LinkObject, NodeObject } from '3d-force-graph'
import type { GraphLink, GraphNode, MemoryGraph } from '../../stores/memoryGraph'

/** What the simulation holds: our node plus the x/y/z it writes, and links whose
 *  ends it swaps from ids to node objects. */
type SimNode = GraphNode & NodeObject
type SimLink = Omit<GraphLink, 'source' | 'target'> & LinkObject<SimNode>
type Graph = ForceGraph3DInstance<SimNode, SimLink>

const TYPE_TOKEN: Record<GraphNode['type'], string> = {
  yuri: '--acc', project: '--plan', note: '--good', 'user-note': '--mut', person: '--warn',
  conversation: '--dim', fact: '--ink', preference: '--danger', task: '--warn',
}
const TYPE_SIZE: Partial<Record<GraphNode['type'], number>> = { yuri: 14, project: 6 }

export function webglAvailable(): boolean {
  try { const c = document.createElement('canvas'); return !!(c.getContext('webgl2') || c.getContext('webgl')) } catch { return false }
}

const endId = (e: unknown) => (typeof e === 'object' && e ? (e as { id: string }).id : String(e))

/**
 * The 3D graph. 3d-force-graph (three.js) is imported on first mount so it never
 * weighs on startup; the instance is destroyed on unmount so leaving the view
 * frees its WebGL context. Colours come from the design tokens, so the graph
 * follows the theme.
 */
export default function MemoryGraphCanvas({ graph, focusId, onSelect }: {
  graph: MemoryGraph; focusId: string | null; onSelect: (id: string) => void
}) {
  const host = useRef<HTMLDivElement>(null)
  const fg = useRef<Graph | null>(null)
  const hover = useRef<{ node: string | null; near: Set<string> }>({ node: null, near: new Set() })
  // The graph is built once; read the latest props through refs so its callbacks never go stale.
  const latest = useRef({ graph, onSelect })
  latest.current = { graph, onSelect }
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let disposed = false
    let ro: ResizeObserver | null = null
    // Re-frame after every layout settle until the user moves the camera themselves.
    let userMoved = false
    void import('3d-force-graph').then(({ default: ForceGraph3D }) => {
      if (disposed || !host.current) return
      const el = host.current
      const css = getComputedStyle(document.documentElement)
      const color = (n: SimNode) => css.getPropertyValue(TYPE_TOKEN[n.type]).trim() || '#999'
      // Dimmed (non-neighbour) nodes on hover.
      const dim = css.getPropertyValue('--line2').trim() || '#444'
      // Links must read against --bg; --line2 is almost the background colour.
      const link = css.getPropertyValue('--mut').trim() || '#999'
      const hot = css.getPropertyValue('--acc').trim() || '#d86'
      // A link touching the hovered node is drawn bold and in the accent colour.
      const isHot = (l: SimLink) => {
        const h = hover.current.node
        return !!h && (endId(l.source) === h || endId(l.target) === h)
      }
      const g = (new ForceGraph3D(el, { controlType: 'orbit' }) as unknown as Graph)
        .backgroundColor('rgba(0,0,0,0)')
        .showNavInfo(false)
        // No node dragging: on drag end 3d-force-graph fires a synthetic pointerup with
        // no pointerId, and three r186's OrbitControls — still tracking the real mouse
        // pointer, whose position it never recorded — crashes reading `.x` of undefined.
        // Dragging would also pin nodes and distort the layout; click + orbit is enough.
        .enableNodeDrag(false)
        .nodeId('id')
        .nodeLabel((n) => n.label)
        .nodeVal((n) => TYPE_SIZE[n.type] ?? 1 + Math.min(4, n.weight / 4))
        .nodeColor((n) => {
          const h = hover.current
          return !h.node || h.near.has(n.id) ? color(n) : dim
        })
        .nodeOpacity(0.92)
        .nodeRelSize(3)
        .nodeResolution(16)
        .linkColor((l) => (isHot(l) ? hot : link))
        .linkOpacity(0.5)
        .linkWidth((l) => (isHot(l) ? 1.2 : 0))
        .linkDirectionalParticles((l) => (l.kind === 'wikilink' ? 2 : 0))
        .linkDirectionalParticleWidth(1.2)
        .cooldownTicks(200)
        // Frame the whole graph each time the layout settles (it re-settles when new
        // memories arrive) — the default camera distance is fixed, so a large memory
        // would otherwise overflow the canvas. Stops once the user takes the camera.
        .onEngineStop(() => {
          if (!userMoved) g.zoomToFit(600, 40)
        })
        .onNodeClick((n) => latest.current.onSelect(n.id))
        .onNodeHover((n) => {
          const near = new Set<string>()
          if (n) {
            near.add(n.id)
            for (const l of g.graphData().links) {
              const s = endId(l.source), t = endId(l.target)
              if (s === n.id) near.add(t)
              if (t === n.id) near.add(s)
            }
          }
          hover.current = { node: n?.id ?? null, near }
          el.style.cursor = n ? 'pointer' : 'grab'
          // Re-setting the same accessors makes the graph re-evaluate them.
          g.nodeColor(g.nodeColor()).linkColor(g.linkColor()).linkWidth(g.linkWidth())
        })
      fg.current = g
      // Once the user orbits or zooms, stop re-framing over their view.
      ;(g.controls() as { addEventListener?: (t: string, f: () => void) => void }).addEventListener?.('start', () => { userMoved = true })
      const fit = () => { g.width(el.clientWidth).height(el.clientHeight) }
      fit()
      ro = new ResizeObserver(fit)
      ro.observe(el)
      const data = latest.current.graph
      g.graphData({ nodes: data.nodes.map((n) => ({ ...n })), links: data.links.map((l) => ({ ...l })) })
    }).catch((err) => { console.error('[memory graph] failed to load:', err); setFailed(true) })
    return () => {
      disposed = true
      ro?.disconnect()
      try { fg.current?._destructor() } catch { /* already gone */ }
      fg.current = null
    }
  }, [])

  // New data: keep positions of nodes that already exist so the layout does not jump.
  useEffect(() => {
    const g = fg.current
    if (!g) return
    const prev = new Map(g.graphData().nodes.map((n) => [n.id, n]))
    g.graphData({
      nodes: graph.nodes.map((n) => ({ ...(prev.get(n.id) ?? {}), ...n })),
      links: graph.links.map((l) => ({ ...l })),
    })
  }, [graph])

  // Fly to the focused node.
  useEffect(() => {
    const g = fg.current
    if (!g || !focusId) return
    const n = g.graphData().nodes.find((x) => x.id === focusId)
    if (!n || n.x === undefined || n.y === undefined || n.z === undefined) return
    const d = 70
    const r = 1 + d / Math.max(1, Math.hypot(n.x, n.y, n.z))
    g.cameraPosition({ x: n.x * r, y: n.y * r, z: n.z * r }, { x: n.x, y: n.y, z: n.z }, 900)
  }, [focusId])

  // Pause rendering while the window is hidden.
  useEffect(() => {
    const yuri = (window as any).yuri
    return yuri?.onWindowVisibility?.((visible: boolean) => {
      const g = fg.current
      if (!g) return
      if (visible) g.resumeAnimation(); else g.pauseAnimation()
    })
  }, [])

  if (failed) return <p className="viewsub">The 3D view could not start here — use the list.</p>
  return <div ref={host} className="memgraph" />
}
