import { useEffect } from 'react'
import { useUIStore } from '../stores/ui'
import { Icon } from './ui'

/**
 * The one interrupting modal: something Yuri PUSHES at the user mid-conversation
 * via the show_dashboard_modal tool.
 *
 * Rail views are not modals — they step aside beside her. This is the opposite
 * gesture on purpose: it dims the stage and takes the centre, because she asked
 * for the user's attention rather than the user asking for hers.
 */
export default function PushedModal() {
  const modal = useUIStore((s) => s.modal)
  const close = useUIStore((s) => s.closeModal)

  // Escape closes it. Bound only while open, so it never swallows Escape from
  // anything else on the stage.
  useEffect(() => {
    if (!modal.isOpen) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [modal.isOpen, close])

  if (!modal.isOpen) return null

  return (
    <div
      className="scrim"
      // Only a click on the scrim itself closes — a drag that ends out here
      // after selecting text inside must not dismiss what the user was reading.
      onClick={(e) => { if (e.target === e.currentTarget) close() }}
    >
      <div className="modal" role="dialog" aria-modal="true" aria-label={modal.title || 'From Yuri'}>
        <div className="modal-head">
          <h2>{modal.title || 'From Yuri'}</h2>
          <button type="button" className="iconbtn" onClick={close} aria-label="Close">
            <Icon name="close" size={14} />
          </button>
        </div>
        <div className="modal-body scrollarea selectable">
          {/* `code` and `markdown` both arrive as plain text from the tool; a
              <pre> keeps the whitespace either way, which is the part that
              matters. Rendering markdown to HTML would mean trusting model
              output as markup, and it is not worth it for a read-only panel. */}
          {modal.type === 'text'
            ? <div style={{ whiteSpace: 'pre-wrap' }}>{modal.content}</div>
            : <pre>{modal.content}</pre>}
        </div>
      </div>
    </div>
  )
}
