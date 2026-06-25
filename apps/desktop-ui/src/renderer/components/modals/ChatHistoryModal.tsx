import { useEffect, useState } from 'react'
import GenericModal from '../overlays/GenericModal'
import { useChatHistoryStore, type ChatSession } from '../../stores/chat-history'

function when(ts: number): string {
  try {
    const d = new Date(ts)
    const today = new Date()
    const sameDay = d.toDateString() === today.toDateString()
    return sameDay
      ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      : d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
  } catch {
    return ''
  }
}

interface ChatHistoryModalProps {
  isOpen: boolean
  onClose: () => void
  onRequest: () => void
}

export default function ChatHistoryModal({ isOpen, onClose, onRequest }: ChatHistoryModalProps) {
  const sessions = useChatHistoryStore((s) => s.sessions)
  const loaded = useChatHistoryStore((s) => s.loaded)
  const [expanded, setExpanded] = useState<Set<string>>(new Set())

  // Fetch fresh history each time the panel opens, and expand the newest session.
  useEffect(() => {
    if (isOpen) onRequest()
  }, [isOpen, onRequest])

  useEffect(() => {
    if (sessions.length > 0) setExpanded((prev) => (prev.size === 0 ? new Set([sessions[0].id]) : prev))
  }, [sessions])

  const toggle = (id: string) =>
    setExpanded((prev) => {
      const next = new Set(prev)
      next.has(id) ? next.delete(id) : next.add(id)
      return next
    })

  const nonEmpty = sessions.filter((s) => s.messages.length > 0)

  return (
    <GenericModal isOpen={isOpen} onClose={onClose} title="CONVERSATIONS">
      <div className="flex flex-col gap-2">
        {!loaded && <p className="text-white/30 text-xs font-mono py-8 text-center">Loading…</p>}
        {loaded && nonEmpty.length === 0 && (
          <p className="text-white/30 text-xs font-mono py-8 text-center">No conversations yet.</p>
        )}
        {nonEmpty.map((session: ChatSession, i: number) => {
          const isOpenSess = expanded.has(session.id)
          const title = session.summary || (session.endedAt ? 'Conversation' : 'Current session')
          return (
            <div key={session.id} className="rounded-xl border border-white/8 overflow-hidden bg-white/[0.02]">
              <button
                onClick={() => toggle(session.id)}
                className="w-full flex items-center justify-between gap-3 px-3 py-2.5 text-left hover:bg-white/[0.03]"
              >
                <div className="min-w-0">
                  <div className="text-[12px] text-white/85 truncate">{title}</div>
                  <div className="text-[10px] text-white/35 font-mono">
                    {when(session.startedAt)} · {session.messages.length} messages{!session.endedAt && i === 0 ? ' · live' : ''}
                  </div>
                </div>
                <span className="text-white/30 text-xs flex-shrink-0">{isOpenSess ? '▾' : '▸'}</span>
              </button>
              {isOpenSess && (
                <div className="px-3 pb-3 pt-1 flex flex-col gap-2 border-t border-white/5">
                  {session.messages.map((m, idx) => (
                    <div key={idx} className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                      <div
                        className={`max-w-[80%] px-3 py-2 rounded-2xl text-[12px] leading-snug ${
                          m.role === 'user'
                            ? 'bg-cyan-500/10 border border-cyan-500/20 text-white/85'
                            : 'bg-purple-500/10 border border-purple-500/20 text-white/85'
                        }`}
                      >
                        <span
                          className={`text-[8px] uppercase tracking-wider font-mono font-black mr-2 ${
                            m.role === 'user' ? 'text-cyan-400' : 'text-purple-300'
                          }`}
                        >
                          {m.role === 'user' ? 'You' : 'Yuri'}
                        </span>
                        {m.content}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )
        })}
      </div>
    </GenericModal>
  )
}
