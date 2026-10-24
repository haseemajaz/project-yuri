import { useMemo } from 'react'
import { pendingApprovals, usePermissionsStore } from '../../stores/permissions'
import { pendingQuestions, useAgentWatchStore } from '../../stores/agent-watch'
import { useRoutinesStore } from '../../stores/routines'
import { useUIStore } from '../../stores/ui'
import { needsYou, type NeedsItem } from '../../lib/home/needs-you'

const SHOWN = 4
const PIP: Record<NeedsItem['kind'], string> = { approval: 'warn', question: 'plan', result: 'acc' }

/**
 * What is waiting on the user. Answering an approval here is the same reply the
 * toasts send; whichever window answers first wins and the daemon clears the rest.
 */
export default function NeedsYouCard({ now, onSend }: { now: number; onSend: (msg: Record<string, unknown>) => void }) {
  const requests = usePermissionsStore((s) => s.requests)
  const sending = usePermissionsStore((s) => s.sending)
  const markSending = usePermissionsStore((s) => s.markSending)
  const questions = useAgentWatchStore((s) => s.questions)
  const routines = useRoutinesStore((s) => s.routines)
  const setView = useUIStore((s) => s.setView)

  const items = useMemo(() => needsYou({
    approvals: pendingApprovals({ requests }),
    questions: pendingQuestions({ questions }),
    routines,
    now,
  }), [requests, questions, routines, now])

  const reply = (id: string, r: 'once' | 'reject') => {
    markSending(id)
    onSend({ type: 'permission_reply', id, reply: r })
  }

  return (
    <article className="gcard">
      <div className="ghead">
        <b>Needs you</b>
        {items.length > 0 && <span className="count">{items.length}</span>}
      </div>
      {items.length === 0 ? (
        <div className="gempty">Nothing is waiting on you.</div>
      ) : (
        <ul className="asks">
          {items.slice(0, SHOWN).map((it) => (
            <li className="ask" key={`${it.kind}:${it.id}`}>
              <span className="pip" data-tone={PIP[it.kind]} />
              <div>
                <div className="who">{it.who}</div>
                <div className="txt">
                  {it.kind === 'question' ? `"${it.text}"` : it.text || 'Ready'}
                  {it.command && <> <code>{it.command}</code></>}
                </div>
                {it.kind === 'approval' && (
                  <div className="acts">
                    <button type="button" className="hbtn hbtn-pri" disabled={!!sending[it.id]} onClick={() => reply(it.id, 'once')}>Allow once</button>
                    <button type="button" className="hbtn" disabled={!!sending[it.id]} onClick={() => reply(it.id, 'reject')}>Reject</button>
                  </div>
                )}
                {it.kind === 'result' && (
                  <div className="acts">
                    <button type="button" className="hbtn" onClick={() => setView('routines')}>Open</button>
                  </div>
                )}
              </div>
            </li>
          ))}
          {items.length > SHOWN && <li className="asks-more">+{items.length - SHOWN} more</li>}
        </ul>
      )}
    </article>
  )
}
