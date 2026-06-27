import { useEffect, useMemo, useState } from 'react'
import { Loader2, Check, X } from 'lucide-react'
import { useToolsStore, type ToolCallLog } from '../stores/tools'

/** How long a finished tool stays visible before fading out. */
const RECENT_MS = 4000

/** Friendly present-tense label for what Yuri is doing. */
function label(name: string): string {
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
    saveMemoryItem: 'Saving to memory',
    get_memories: 'Recalling memory',
    update_memory_status: 'Updating memory',
    delete_memory: 'Updating memory',
    remember_speaker: 'Remembering your name',
    switch_model: 'Switching model',
    openWebsite: 'Opening a website',
    searchWeb: 'Searching the web',
    getTime: 'Checking the time',
    setReminder: 'Setting a reminder',
    show_dashboard_modal: 'Showing you something',
  }
  return map[name] ?? `Using ${name}`
}

function Pill({ log }: { log: ToolCallLog }) {
  const running = log.status === 'pending'
  const failed = log.status === 'failed'
  const color = running ? '#22d3ee' : failed ? '#fb7185' : '#34d399'
  return (
    <div
      className="flex items-center gap-2 px-3 py-1.5 rounded-full border text-[12px] font-mono whitespace-nowrap"
      style={{ borderColor: `${color}40`, background: `${color}14`, color }}
    >
      {running ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : failed ? <X className="w-3.5 h-3.5" /> : <Check className="w-3.5 h-3.5" />}
      <span>{label(log.name)}{running ? '…' : failed ? ' — failed' : ''}</span>
    </div>
  )
}

/**
 * A prominent, always-visible strip showing what Yuri is doing right now: each backend/browser
 * tool appears the moment it starts (spinner) and flips to ✓/✗ when it finishes, then fades.
 * Zero added latency — driven entirely by the tool events the daemon already emits.
 */
export default function ToolActivityBanner() {
  const logs = useToolsStore((s) => s.logs)
  const [now, setNow] = useState(() => Date.now())

  // Tick so finished pills fade out on time; only while something is active/recent.
  const hasCandidates = logs.some((l) => l.status === 'pending' || l.endedAt)
  useEffect(() => {
    if (!hasCandidates) return
    const id = setInterval(() => setNow(Date.now()), 500)
    return () => clearInterval(id)
  }, [hasCandidates])

  const visible = useMemo(
    () => logs.filter((l) => l.status === 'pending' || (l.endedAt && now - l.endedAt < RECENT_MS)).slice(0, 5),
    [logs, now],
  )
  if (visible.length === 0) return null

  return (
    <div className="relative z-10 w-full max-w-7xl mx-auto mt-2 flex items-center gap-2 flex-wrap">
      <span className="text-[10px] tracking-widest text-white/35 font-mono">YURI IS</span>
      {visible.map((l) => <Pill key={l.id} log={l} />)}
    </div>
  )
}
