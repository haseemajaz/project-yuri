import type { NodeModel } from '../../../lib/team/constellation'
import Orb from '../../shell/Orb'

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
  const width = 640
  const height = 400
  const cx = width / 2
  const cy = height / 2

  // Radii for orbits
  const r1 = 140
  const r2 = 185

  return (
    <div className="tm-live" style={{ position: 'relative', width: '100%', height: 420 }}>
      {/* Yuri's mini orb at the center */}
      <div
        style={{
          position: 'absolute',
          left: cx - 60,
          top: cy - 60,
          width: 120,
          height: 120,
          pointerEvents: 'none',
          display: 'grid',
          placeItems: 'center',
          zIndex: 2,
        }}
      >
        <Orb mode="mini" />
        <span
          className="tm-corename"
          style={{
            position: 'absolute',
            bottom: 6,
            left: '50%',
            transform: 'translateX(-50%)',
          }}
        >
          YURI
        </span>
      </div>

      <svg
        className="tm-cons"
        viewBox={`0 0 ${width} ${height}`}
        style={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }}
      >
        {/* Tethers and flow dashes */}
        <g id="cons-teth">
          {nodes.map((node) => {
            const rad = (node.angle * Math.PI) / 180
            const r = node.orbit === 1 ? r1 : r2
            const nx = cx + r * Math.cos(rad)
            const ny = cy + r * Math.sin(rad)

            return (
              <g key={`teth-${node.id}`}>
                <line
                  className="tm-teth"
                  x1={cx}
                  y1={cy}
                  x2={nx}
                  y2={ny}
                />
                {node.flowing && (
                  <line
                    className="tm-flow"
                    data-tone={node.tone === 'needs' ? 'waiting' : node.tone}
                    x1={cx}
                    y1={cy}
                    x2={nx}
                    y2={ny}
                  />
                )}
              </g>
            )
          })}
        </g>

        {/* Nodes */}
        <g id="cons-nodes">
          {nodes.map((node) => {
            const rad = (node.angle * Math.PI) / 180
            const r = node.orbit === 1 ? r1 : r2
            const nx = cx + r * Math.cos(rad)
            const ny = cy + r * Math.sin(rad)
            const isSel = selectedTaskId === node.id

            return (
              <g
                key={node.id}
                className="tm-node const-node"
                data-tone={node.tone === 'needs' ? 'waiting' : node.tone}
                data-sel={String(isSel)}
                transform={`translate(${nx.toFixed(1)}, ${ny.toFixed(1)})`}
                onClick={() => onSelectNode(node.id)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    onSelectNode(node.id)
                  }
                }}
              >
                <rect className="tm-sel" x="-27" y="-27" width="54" height="54" rx="15" />
                <rect className="tm-box" x="-21" y="-21" width="42" height="42" rx="11" />
                <text className="tm-ini" textAnchor="middle" y="5">
                  {node.initials}
                </text>
                <text className="tm-nname" textAnchor="middle" y="36">
                  {node.label}
                </text>
              </g>
            )
          })}
        </g>
      </svg>
    </div>
  )
}
