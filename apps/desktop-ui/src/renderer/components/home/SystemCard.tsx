import { useEffect, useMemo, useRef, useState } from 'react'
import { useSystemStatsStore } from '../../stores/systemStats'
import { useConnectionStore } from '../../stores/connection'
import { isWindowVisible, onWindowVisibilityChange } from '../../lib/visibility'
import {
  batteryText, fmtBytes, fmtUptime, gauges, sparkPoints, type SystemStats, type ThermalState,
} from '../../lib/home/system'

const POLL_MS = 3000
const SPARK_W = 120
const SPARK_H = 22

type YuriBridge = { getThermalState?: () => Promise<string> }

/** CPU, memory, disk, heat, battery and the busiest apps on the Mac Yuri runs on.
 *  Polls only while this window is on screen and Home is in front (`active`). */
export default function SystemCard({ active, onSend }: { active: boolean; onSend: (msg: Record<string, unknown>) => void }) {
  const stats = useSystemStatsStore((s) => s.stats)
  const history = useSystemStatsStore((s) => s.cpuHistory)
  const link = useConnectionStore((s) => s.link)
  const [visible, setVisible] = useState(isWindowVisible)
  const [thermal, setThermal] = useState<ThermalState>('unknown')
  // A ref, so a parent that passes a fresh onSend each render does not restart the poll.
  const sendRef = useRef(onSend)
  sendRef.current = onSend

  useEffect(() => onWindowVisibilityChange(setVisible), [])

  useEffect(() => {
    if (!active || !visible || link !== 'up') return
    const bridge = (window as { yuri?: YuriBridge }).yuri
    const tick = () => {
      sendRef.current({ type: 'get_system_stats' })
      bridge?.getThermalState?.().then((t) => setThermal(t as ThermalState), () => {})
    }
    tick()
    const id = window.setInterval(tick, POLL_MS)
    return () => window.clearInterval(id)
  }, [active, visible, link])

  const rows = useMemo(() => (stats ? gauges(stats, thermal) : []), [stats, thermal])
  const spark = useMemo(() => sparkPoints(history, SPARK_W, SPARK_H), [history])

  return (
    <article className="gcard sys">
      <div className="ghead">
        <b>This Mac</b>
        {stats && <span className="sys-host" title={`${stats.host} · ${stats.chip}`}>{stats.chip}</span>}
      </div>
      {!stats ? (
        <div className="gempty">Reading the system…</div>
      ) : (
        <>
          <div className="sys-grid">
            {rows.map((g) => (
              <div className="sys-g" key={g.key} data-tone={g.tone}>
                <div className="sys-l">{g.label}</div>
                <div className="sys-v">{g.value}</div>
                {g.key === 'cpu' && spark ? (
                  <svg className="sys-spark" viewBox={`0 0 ${SPARK_W} ${SPARK_H}`} preserveAspectRatio="none" aria-hidden="true">
                    <polyline points={spark} />
                  </svg>
                ) : (
                  <div className="sys-bar" aria-hidden="true">
                    {g.fill != null && <i style={{ width: `${Math.max(2, Math.min(100, g.fill))}%` }} />}
                  </div>
                )}
                <div className="sys-s" title={g.sub}>{g.sub}</div>
              </div>
            ))}
          </div>
          {stats.top.length > 0 && (
            <ul className="sys-top" aria-label="Busiest apps">
              {stats.top.map((p, i) => (
                <li key={`${i}:${p.name}`}>
                  <span className="nm" title={p.name}>{p.name}</span>
                  <span className="c">{Math.round(p.cpu)}%</span>
                  <span className="m">{fmtBytes(p.memBytes)}</span>
                </li>
              ))}
            </ul>
          )}
          <div className="gfoot">
            {stats.battery ? <Battery b={stats.battery} /> : <span>{stats.host}</span>}
            <span>up {fmtUptime(stats.uptimeSec)}</span>
          </div>
        </>
      )}
    </article>
  )
}

function Battery({ b }: { b: NonNullable<SystemStats['battery']> }) {
  const t = batteryText(b)
  return (
    <span className="sys-batt" data-tone={t.tone}>
      <span className="v">{b.charging ? '⚡' : ''}{t.value}</span> {t.sub}
    </span>
  )
}
