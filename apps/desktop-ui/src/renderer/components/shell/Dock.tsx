import { useCallback, useEffect, useRef, useState } from 'react'
import { useConversationStore } from '../../stores/conversation'
import { useConnectionStore, type DisplayState } from '../../stores/connection'
import { useAudioStore } from '../../stores/audio'
import { useToolsStore } from '../../stores/tools'
import { useJobsStore, visibleJobs } from '../../stores/jobs'
import Waveform from '../Waveform'
import JobPanel, { jobTone } from './JobPanel'
import { agentLabel } from '../../lib/brain-progress'

/**
 * The dock: the bottom-right panel that carries the live conversation.
 *
 * It is the one piece of chrome that stays put while views come and go — the
 * transcript is the thread of the session, so a view opening must not scroll it
 * away. That is why it lives in Stage above the view panel rather than inside
 * any one view.
 */
/** `job:<id>` is a background agent's own tab — one per dispatched job. */
type Tab = 'thread' | 'doing' | `job:${string}`

interface DockProps {
  displayState: DisplayState
  onSendText: (text: string) => void
  onCancelJob: (id: string) => void
  onOpenOpencode: (sessionId?: string, directory?: string) => void
  onOpenTerminal: (sessionId: string, directory?: string) => void
}

/** Friendly present-tense label for what Yuri is doing. */
function toolLabel(name: string): string {
  if (name.startsWith('mcp_')) return `Using ${name.split('_')[1] ?? 'a connected tool'}`
  const map: Record<string, string> = {
    think: 'Thinking it through',
    dispatch_subagent: 'Running a background agent',
    check_agent_status: 'Checking the background agent',
    cancel_agent_task: 'Cancelling the agent task',
    run_shell_command: 'Running a command',
    execute_applescript: 'Controlling your Mac',
    capture_screen: 'Looking at your screen',
    type_text: 'Typing',
    press_key: 'Pressing keys',
    click_at: 'Clicking',
    save_memory: 'Saving to memory',
    get_memories: 'Recalling memory',
    update_memory_status: 'Updating memory',
    delete_memory: 'Updating memory',
    remember_speaker: 'Remembering your name',
    switch_model: 'Switching model',
    set_mute: 'Muting your microphone',
    openWebsite: 'Opening a website',
    searchWeb: 'Searching the web',
    getTime: 'Checking the time',
    setReminder: 'Setting a reminder',
    show_dashboard_modal: 'Showing you something',
    present_content: 'Showing you something',
  }
  return map[name] ?? `Using ${name}`
}

function statusLine(display: DisplayState, muted: boolean, busy: number, error: string | null) {
  if (error) return { cls: 'error', lead: 'Problem', task: error }
  if (display === 'disconnected') return { cls: '', lead: 'Asleep', task: 'no session running' }
  if (display === 'connecting') return { cls: 'working', lead: 'Waking', task: 'opening the live session' }
  if (muted) return { cls: 'attn', lead: 'Muted', task: 'nothing you say is reaching her' }
  if (busy > 0) return { cls: 'working', lead: 'Working', task: `${busy} tool${busy === 1 ? '' : 's'} in flight` }
  if (display === 'speaking') return { cls: 'working', lead: 'Speaking', task: 'answering you' }
  if (display === 'watching') return { cls: '', lead: 'Watching', task: 'your screen, and listening' }
  return { cls: '', lead: 'Listening', task: 'go ahead' }
}

export default function Dock({ displayState, onSendText, onCancelJob, onOpenOpencode, onOpenTerminal }: DockProps) {
  const messages = useConversationStore((s) => s.messages)
  const userTranscript = useConversationStore((s) => s.userTranscript)
  const yuriTranscript = useConversationStore((s) => s.yuriTranscript)
  const muted = useAudioStore((s) => s.micMuted)
  const error = useConnectionStore((s) => s.error)
  const logs = useToolsStore((s) => s.logs)

  const [tab, setTab] = useState<Tab>('thread')
  const [draft, setDraft] = useState('')

  const jobsState = useJobsStore()
  const jobs = visibleJobs(jobsState)
  const activeJob = tab.startsWith('job:') ? jobsState.jobs[tab.slice(4)] : undefined
  // A closed (or never-seen, after a reconnect) job's tab falls back to the thread.
  useEffect(() => {
    if (tab.startsWith('job:') && (!activeJob || jobsState.dismissed[activeJob.id])) setTab('thread')
  }, [tab, activeJob, jobsState.dismissed])

  const connected = displayState !== 'disconnected' && displayState !== 'connecting'
  const busy = logs.filter((l) => l.status === 'pending').length
  const status = statusLine(displayState, muted, busy, error)

  // Auto-scroll to the latest line, with the top/bottom fade hints. The fades
  // are the only cue that there is more above once the thread is long.
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const hideRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const updateFades = useCallback(() => {
    const el = scrollRef.current
    const wrap = wrapRef.current
    if (!el || !wrap) return
    wrap.classList.toggle('more-above', el.scrollTop > 4)
    wrap.classList.toggle('more-below', el.scrollHeight - el.scrollTop - el.clientHeight > 4)
  }, [])

  useEffect(() => {
    const el = scrollRef.current
    if (el) el.scrollTop = el.scrollHeight
    updateFades()
  }, [messages, userTranscript, yuriTranscript, tab, activeJob?.output, updateFades])

  useEffect(() => {
    window.addEventListener('resize', updateFades)
    return () => window.removeEventListener('resize', updateFades)
  }, [updateFades])

  useEffect(() => () => { if (hideRef.current) clearTimeout(hideRef.current) }, [])

  const send = () => {
    const text = draft.trim()
    if (!text || !connected) return
    onSendText(text)
    setDraft('')
  }

  const empty = messages.length === 0 && !userTranscript && !yuriTranscript
  const recent = logs.slice(0, 40)

  return (
    <section className="dock" aria-label="Live conversation">
      <div className="dtabs" role="tablist" aria-label="Dock">
        <button
          type="button" role="tab" className="tab"
          aria-selected={tab === 'thread'} onClick={() => setTab('thread')}
        >
          Conversation
        </button>
        <button
          type="button" role="tab" className="tab"
          aria-selected={tab === 'doing'} onClick={() => setTab('doing')}
        >
          Doing{busy > 0 ? ` (${busy})` : ''}
        </button>
        {jobs.map((j) => {
          const key: Tab = `job:${j.id}`
          return (
            <span key={j.id} className="tab-job">
              <button
                type="button" role="tab" className="tab"
                aria-selected={tab === key} onClick={() => setTab(key)}
                title={j.task}
              >
                <span className={`dotmark ${jobTone(j.status)}`} aria-hidden="true" />
                {agentLabel(j.agent)} · {j.id.replace(/^job_/, '').slice(0, 4)}
              </button>
              {j.status !== 'running' && (
                <button
                  type="button" className="tab-close" aria-label={`Close ${agentLabel(j.agent)} job tab`}
                  onClick={() => jobsState.dismiss(j.id)}
                >
                  ×
                </button>
              )}
            </span>
          )
        })}
        <span className="dlive">
          <span
            className={`dotmark ${busy > 0 ? 'good' : muted ? 'bad' : connected ? 'acc' : ''}`}
            aria-hidden="true"
          />
        </span>
      </div>

      {!activeJob && (
        <div className={`dstatus ${status.cls}`}>
          <b>{status.lead}</b> {status.task}
        </div>
      )}

      <div className="dthread-wrap" ref={wrapRef}>
        <div
          className="dthread"
          ref={scrollRef}
          onScroll={() => {
            const el = scrollRef.current
            if (!el) return
            el.classList.add('scrolling')
            if (hideRef.current) clearTimeout(hideRef.current)
            hideRef.current = setTimeout(() => el.classList.remove('scrolling'), 1000)
            updateFades()
          }}
        >
          {activeJob ? (
            <JobPanel job={activeJob} onCancel={onCancelJob} onOpenOpencode={(j) => onOpenOpencode(j.sessionId, j.cwd)} onOpenTerminal={(j) => j.sessionId && onOpenTerminal(j.sessionId, j.cwd)} />
          ) : tab === 'thread' ? (
            empty ? (
              <div className="dthread-empty">
                Nothing said yet. Connect, then talk — or type below.
              </div>
            ) : (
              <>
                {messages.map((m) => (
                  <div key={m.id} className={`turn ${m.role === 'assistant' ? 'her' : 'mine'}`}>
                    <span className="turn-who">{m.role === 'assistant' ? 'Yuri' : 'You'}</span>
                    <span className="turn-text">{m.content}</span>
                  </div>
                ))}
                {/* The turn in flight, rendered as the tail rather than as a
                    separate box: it becomes a committed turn in place. */}
                {userTranscript && (
                  <div className="turn mine">
                    <span className="turn-who">You</span>
                    <span className="turn-text">{userTranscript}</span>
                  </div>
                )}
                {yuriTranscript && (
                  <div className="turn her">
                    <span className="turn-who">Yuri</span>
                    <span className="turn-text">{yuriTranscript}</span>
                  </div>
                )}
              </>
            )
          ) : recent.length === 0 ? (
            <div className="dthread-empty">
              Nothing run yet. Every tool she reaches for shows up here as it happens.
            </div>
          ) : (
            recent.map((l) => (
              <div key={l.id} className="turn">
                <span className="turn-who">
                  <span
                    className={`dotmark ${l.status === 'pending' ? 'warn' : l.status === 'failed' ? 'bad' : 'good'}`}
                    aria-hidden="true"
                  />
                  {new Date(l.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                </span>
                <span className="turn-text">
                  {toolLabel(l.name)}
                  {l.status === 'pending' ? '…' : l.status === 'failed' ? ' — failed' : ''}
                </span>
              </div>
            ))
          )}
        </div>
      </div>

      <form
        className="comp"
        onSubmit={(e) => { e.preventDefault(); send() }}
      >
        <span className="chip" aria-hidden="true" />
        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              send()
            }
          }}
          rows={Math.min(4, Math.max(1, draft.split('\n').length))}
          disabled={!connected}
          placeholder={connected
            ? 'Type a task, question, note, or link — Enter sends'
            : 'Connect to type to Yuri…'}
          aria-label="Message Yuri"
        />
        <button className="send" type="submit" disabled={!connected || !draft.trim()} aria-label="Send">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7" /></svg>
        </button>
      </form>

      {/* Muted, the strip labels itself rather than drawing a flat line the user
          has to interpret. */}
      <div className="dwave" data-muted={muted && displayState !== 'speaking'}>
        <Waveform />
      </div>
    </section>
  )
}
