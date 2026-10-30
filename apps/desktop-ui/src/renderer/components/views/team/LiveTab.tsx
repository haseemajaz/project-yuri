import { useMemo, useState, useEffect } from 'react'
import { useBrainTasksStore } from '../../../stores/brainTasks'
import { useSpecialistsStore } from '../../../stores/specialists'
import { constellation } from '../../../lib/team/constellation'
import Constellation from './Constellation'
import RunPanel from './RunPanel'

export interface LiveTabProps {
  onSend: (msg: Record<string, unknown>) => void
  onOpenSpecialistsTabWith?: (specialistId: string) => void
}

export default function LiveTab({ onSend, onOpenSpecialistsTabWith }: LiveTabProps) {
  const tasks = useBrainTasksStore((s) => s.tasks)
  const specialists = useSpecialistsStore((s) => s.specialists)
  const selectedTaskId = useSpecialistsStore((s) => s.selectedTaskId)
  const selectTask = useSpecialistsStore((s) => s.selectTask)

  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [])

  const { nodes, roster } = useMemo(
    () => constellation({ tasks, specialists, now }),
    [tasks, specialists, now]
  )

  const workingCount = nodes.filter((n) => n.tone === 'working').length
  const needsCount = nodes.filter((n) => n.tone === 'needs').length

  return (
    <div className="viewsec">
      <div className="tm-livebar">
        <div className="tm-sum">
          <b>{nodes.length}</b> working for Yuri
          {needsCount > 0 && (
            <>
              {' · '}
              <b className="warn">
                {needsCount} need{needsCount === 1 ? 's' : ''} you
              </b>
            </>
          )}
        </div>
        <div className="tm-legend">
          <span>
            <i />working
          </span>
          <span>
            <i className="w" />needs you
          </span>
        </div>
      </div>

      <div style={{ display: 'flex', gap: 16, position: 'relative' }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <Constellation
            nodes={nodes}
            selectedTaskId={selectedTaskId}
            onSelectNode={(id) => selectTask(selectedTaskId === id ? null : id)}
          />

          {/* Idle roster strip */}
          <div className="tm-roster" style={{ position: 'relative', marginTop: 12 }}>
            <span className="flabel">Idle</span>
            {roster.length > 0 ? (
              roster.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  className="chip tm-idle"
                  title={s.goodAt}
                  onClick={() => onOpenSpecialistsTabWith?.(s.id)}
                >
                  <span className="tm-mini">{s.initials}</span>
                  {s.name}
                </button>
              ))
            ) : (
              <span className="tm-dim">Everyone is busy.</span>
            )}
          </div>
        </div>

        {selectedTaskId && (
          <RunPanel
            taskId={selectedTaskId}
            onClose={() => selectTask(null)}
            onSend={onSend}
            onOpenEditSpecialist={(spId) => onOpenSpecialistsTabWith?.(spId)}
          />
        )}
      </div>
    </div>
  )
}
