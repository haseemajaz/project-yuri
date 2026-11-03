import { useSuggestionsStore } from '../stores/suggestions'
import { useConnectionStore } from '../stores/connection'
import { cardActions, type SuggestionUI } from '../lib/suggestions'
import { Icon } from './ui'

type Action = 'do' | 'show' | 'not_now' | 'helpful' | 'not_helpful'

interface Props {
  onFeedback: (id: string, action: Action) => void
  /** Show me: the notch's own focus for that agent session (not gated: it types nothing). */
  onFocus: (sessionKey: string) => void
}

/**
 * Yuri's proactive offers (daemon awareness/suggestion-service.ts), in the toast stack under
 * approvals. They never act on their own: Do it hands the offer to her as the user's yes,
 * and she asks for anything she then does. An unanswered card goes after 5 minutes.
 */
export default function SuggestionCards({ onFeedback, onFocus }: Props) {
  const list = useSuggestionsStore((s) => s.list)
  const rated = useSuggestionsStore((s) => s.rated)
  const voiceOn = useConnectionStore((s) => s.status === 'connected')
  if (list.length === 0) return null
  return (
    <div className="toasts suggestions" aria-live="polite">
      {list.map((s) => (
        <Card key={s.id} s={s} voiceOn={voiceOn} onFeedback={onFeedback} onFocus={onFocus} onRated={() => rated(s.id)} />
      ))}
    </div>
  )
}

function Card({ s, voiceOn, onFeedback, onFocus, onRated }: {
  s: SuggestionUI
  voiceOn: boolean
  onFeedback: Props['onFeedback']
  onFocus: Props['onFocus']
  onRated: () => void
}) {
  const can = cardActions(s, voiceOn)
  const rate = (a: 'helpful' | 'not_helpful') => { onRated(); onFeedback(s.id, a) }
  return (
    <div className="toast suggestion" role="dialog" aria-labelledby={`sug-${s.id}`}>
      <Icon name="bell" />
      <div className="toast-main">
        <div className="toast-eyebrow">Yuri noticed</div>
        <div className="toast-title" id={`sug-${s.id}`}>{s.title}</div>
        <div className="toast-detail">{s.detail}</div>
        {s.evidence && <div className="approval-target mono selectable" title="What she saw">“{s.evidence}”</div>}
        <div className="approval-actions">
          <button
            type="button" className="btn primary" disabled={!can.doIt} onClick={() => onFeedback(s.id, 'do')}
            title={can.doIt ? 'Ask Yuri to help with this' : 'Turn voice on to hand this to Yuri'}
          >
            Do it
          </button>
          {can.show && s.sessionKey && (
            <button type="button" className="btn" onClick={() => { onFocus(s.sessionKey as string); onFeedback(s.id, 'show') }}>Show me</button>
          )}
          <button type="button" className="btn" onClick={() => onFeedback(s.id, 'not_now')}>Not now</button>
        </div>
        {!s.rated && (
          <div className="suggestion-rate">
            Was this worth raising?
            <button type="button" className="linkbtn" onClick={() => rate('helpful')}>Helpful</button>
            <button type="button" className="linkbtn" onClick={() => rate('not_helpful')}>Not helpful</button>
          </div>
        )}
      </div>
    </div>
  )
}
