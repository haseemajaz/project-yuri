import { useEffect, useMemo, useState } from 'react'
import { useToolsStore, type ToolCallLog } from '../../stores/tools'
import { useBrainTasksStore } from '../../stores/brainTasks'
import { liveThinkText } from '../../lib/brain-progress'
import { Icon } from '../ui'

/** How long a finished tool stays visible before it fades out. */
const RECENT_MS = 4000

/** Friendly present-tense label for what she is doing. */
function label(name: string): string {
  if (name.startsWith('mcp_')) return `Using ${name.split('_')[1] ?? 'a connected tool'}`
  const map: Record<string, string> = {
    think: 'Thinking it through',
    dispatch_subagent: 'Running a background agent',
    check_agent_status: 'Checking the agent',
    cancel_agent_task: 'Cancelling the task',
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

function Pill({ log, live }: { log: ToolCallLog; live: string | null }) {
  const running = log.status === 'pending'
  const failed = log.status === 'failed'
  return (
    <span className={`pill ${running ? 'acc' : failed ? 'bad' : 'good'}`}>
      <Icon
        name={running ? 'spinner' : failed ? 'close' : 'check'}
        size={12}
        className={running ? 'spin' : undefined}
      />
      {log.name === 'think' && running && live ? live : label(log.name)}{running ? '…' : failed ? ' — failed' : ''}
    </span>
  )
}

/**
 * A strip under the top bar showing what Yuri is doing right now: each tool
 * appears the moment it starts and flips to done or failed when it finishes,
 * then fades. Zero added latency — driven entirely by the tool events the
 * daemon already emits.
 */
export default function Doing() {
  const logs = useToolsStore((s) => s.logs)
  const brainTasks = useBrainTasksStore((s) => s.tasks)
  const live = useMemo(() => liveThinkText(brainTasks), [brainTasks])
  const [now, setNow] = useState(() => Date.now())

  // Tick only while something is actually active or recent, so an idle app
  // is not waking React twice a second forever.
  const hasCandidates = logs.some((l) => l.status === 'pending' || l.endedAt)
  useEffect(() => {
    if (!hasCandidates) return
    const id = setInterval(() => setNow(Date.now()), 500)
    return () => clearInterval(id)
  }, [hasCandidates])

  const visible = useMemo(
    () => logs
      .filter((l) => l.status === 'pending' || (l.endedAt && now - l.endedAt < RECENT_MS))
      .slice(0, 4),
    [logs, now],
  )
  if (visible.length === 0) return null

  return (
    <div className="doing" role="status">
      <span className="doing-lead">Yuri is</span>
      {visible.map((l) => <Pill key={l.id} log={l} live={live} />)}
    </div>
  )
}
