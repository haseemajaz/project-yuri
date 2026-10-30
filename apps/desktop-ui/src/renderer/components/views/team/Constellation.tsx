import { useLayoutEffect, useRef, useState } from 'react'
import { consSizes, layoutConstellation, type NodeModel } from '../../../lib/team/constellation'
import Orb from '../../shell/Orb'
import SpecialistOrb from '../../shell/SpecialistOrb'

export interface ConstellationProps {
  nodes: NodeModel[]
  selectedTaskId: string | null
  onSelectNode: (taskId: string) => void
}


export default function Constellation({
  nodes,
  selectedTaskId,
  onSelectNode,
}: ConstellationProps) {
  // Laid out in the view's real pixels: a fixed viewBox scaled to fit put the HTML orb and the
  // SVG tethers in two different coordinate frames, so the lines missed her.
  const hostRef = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })

  useLayoutEffect(() => {
    const el = hostRef.current
    if (!el) return
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight })
    measure()
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null
    ro?.observe(el)
    return () => ro?.disconnect()
  }, [])

  const { cx, cy, points } = layoutConstellation(nodes.map((n) => n.id), size.w, size.h)
  const { core, node: nodeSize } = consSizes(size.w, size.h, nodes.length)
  // Tethers stop at both orbs' visible edges (a mini orb's particles sit within ~0.36 of its box).
  const coreEdge = core * 0.38
  const nodeEdge = nodeSize * 0.4
  const half = nodeSize / 2
  const at = new Map(points.map((p) => [p.id, p]))

  return (
    <div className="tm-live" ref={hostRef}>
      {size.w > 0 && (
        <>
          <div className="tm-core" style={{ left: cx - core / 2, top: cy - core / 2, width: core, height: core }}>
            <Orb mode="mini" />
          </div>
          <span className="tm-corename" style={{ left: cx, top: cy + core * 0.36 }}>YURI</span>

          {/* The nodes' orbs: canvases cannot live in the SVG, so they sit under it at the same points. */}
          {nodes.map((node) => {
            const p = at.get(node.id)
            if (!p) return null
            return (
              <div key={`orb-${node.id}`} className="tm-node-orb" data-tone={node.tone} style={{ left: p.x - half, top: p.y - half, width: nodeSize, height: nodeSize }}>
                <SpecialistOrb hue={node.hue} tone={node.tone} size={nodeSize} />
              </div>
            )
          })}

          <svg className="tm-cons" width={size.w} height={size.h} viewBox={`0 0 ${size.w} ${size.h}`}>
            <g>
              {nodes.map((node) => {
                const p = at.get(node.id)
                if (!p) return null
                const dx = p.x - cx
                const dy = p.y - cy
                const len = Math.hypot(dx, dy) || 1
                const line = {
                  x1: p.x - (dx / len) * nodeEdge,
                  y1: p.y - (dy / len) * nodeEdge,
                  x2: cx + (dx / len) * coreEdge,
                  y2: cy + (dy / len) * coreEdge,
                }
                const tone = node.tone === 'needs' ? 'waiting' : node.tone
                // Drawn only while Yuri is dealing with the run (tetherActive); faded in and out by CSS.
                return (
                  <g key={`teth-${node.id}`} className="tm-tether" data-on={node.tether}>
                    <line className="tm-teth" {...line} />
                    <line className="tm-flow" data-tone={tone} {...line} />
                  </g>
                )
              })}
            </g>

            <g>
              {nodes.map((node) => {
                const p = at.get(node.id)
                if (!p) return null
                return (
                  <g
                    key={node.id}
                    className="tm-node"
                    data-tone={node.tone === 'needs' ? 'waiting' : node.tone}
                    data-kind={node.kind}
                    data-sel={String(selectedTaskId === node.id)}
                    transform={`translate(${p.x.toFixed(1)},${p.y.toFixed(1)})`}
                    onClick={() => onSelectNode(node.id)}
                    role="button"
                    tabIndex={0}
                    aria-label={`${node.label}: ${node.stage}`}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault()
                        onSelectNode(node.id)
                      }
                    }}
                  >
                    <title>{node.task?.title ?? node.label}</title>
                    <rect className="tm-sel" x={-half - 3} y={-half - 3} width={nodeSize + 6} height={nodeSize + 6} rx={half + 3} />
                    {/* Transparent: the orb underneath is the node; this is its click and focus target. */}
                    <rect className="tm-hit" x={-half * 0.85} y={-half * 0.85} width={nodeSize * 0.85} height={nodeSize * 0.85} rx={half * 0.85} />
                    <text className="tm-nname" textAnchor="middle" y={half + 14}>{node.label}</text>
                    <text className="tm-nstage" textAnchor="middle" y={half + 29}>{node.stage}</text>
                    <text className="tm-nagent" textAnchor="middle" y={half + 43}>{node.sub}</text>
                  </g>
                )
              })}
            </g>
          </svg>

          {nodes.length === 0 && <p className="tm-live-empty">Nobody is working for Yuri right now.</p>}
        </>
      )}
    </div>
  )
}
