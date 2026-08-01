import { useState, useRef } from 'react'
import { Send } from 'lucide-react'

interface TaskComposerProps {
  /** Whether the live session is up (composer is disabled when disconnected). */
  connected: boolean
  onSend: (text: string) => void
}

/**
 * Typed input to Yuri: a task, a requirement, a note to remember, or a link to
 * process. Sends into the same live session as voice — Yuri replies in speech
 * and takes action with her tools. Enter sends; Shift+Enter adds a newline.
 */
export default function TaskComposer({ connected, onSend }: TaskComposerProps) {
  const [text, setText] = useState('')
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)

  const submit = () => {
    const trimmed = text.trim()
    if (!trimmed || !connected) return
    onSend(trimmed)
    setText('')
    textareaRef.current?.focus()
  }

  return (
    <div className="w-full px-2 mb-2 flex-shrink-0 z-10">
      <div
        className={`flex items-end gap-2 bg-white/[0.03] backdrop-blur-xl border rounded-2xl p-2 transition-colors ${
          connected ? 'border-white/10 focus-within:border-cyan-500/40' : 'border-white/5 opacity-50'
        }`}
      >
        <textarea
          ref={textareaRef}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              submit()
            }
          }}
          rows={Math.min(4, Math.max(1, text.split('\n').length))}
          placeholder={connected ? 'Type a task, question, note, or link for Yuri…' : 'Connect to type to Yuri…'}
          disabled={!connected}
          className="flex-1 bg-transparent resize-none text-xs text-white placeholder-white/25 focus:outline-none px-2 py-1.5 leading-relaxed max-h-28 scrollbar-thin"
        />
        <button
          onClick={submit}
          disabled={!connected || !text.trim()}
          title="Send to Yuri (Enter)"
          className={`p-2 rounded-xl border transition-all flex-shrink-0 active:scale-95 ${
            connected && text.trim()
              ? 'bg-cyan-500/20 border-cyan-400/30 text-cyan-300 hover:bg-cyan-500/30 cursor-pointer'
              : 'bg-white/5 border-white/5 text-white/20 cursor-default'
          }`}
        >
          <Send className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  )
}
