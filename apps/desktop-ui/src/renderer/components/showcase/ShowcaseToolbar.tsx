import { useShowcaseStore, type ShowcaseDisplayMode } from '../../stores/showcase'
import { Icon } from '../ui'

interface ShowcaseToolbarProps {
  title: string
  displayMode: ShowcaseDisplayMode
  onClose: () => void
}

export default function ShowcaseToolbar({ title, displayMode, onClose }: ShowcaseToolbarProps) {
  const dock = useShowcaseStore((s) => s.dock)
  const undock = useShowcaseStore((s) => s.undock)
  const minimize = useShowcaseStore((s) => s.minimize)

  const isDocked = displayMode === 'docked'

  return (
    <div className="showcase-toolbar">
      <div className="showcase-toolbar-title">
        <span className="showcase-yuri-dot" />
        <h2>{title || 'Showcase'}</h2>
      </div>

      <div className="showcase-toolbar-controls">
        {isDocked ? (
          <button
            type="button"
            className="iconbtn"
            onClick={undock}
            title="Pop out to center modal"
            aria-label="Undock to center"
          >
            <span className="btn-sym">⊡</span>
          </button>
        ) : (
          <button
            type="button"
            className="iconbtn"
            onClick={dock}
            title="Dock beside Yuri (keep stage & voice open)"
            aria-label="Dock to side panel"
          >
            <span className="btn-sym">⊞</span>
          </button>
        )}

        <button
          type="button"
          className="iconbtn"
          onClick={minimize}
          title="Minimize to floating chip"
          aria-label="Minimize"
        >
          <span className="btn-sym">_</span>
        </button>

        <button
          type="button"
          className="iconbtn close-btn"
          onClick={onClose}
          title="Close (Esc)"
          aria-label="Close"
        >
          <Icon name="close" size={14} />
        </button>
      </div>
    </div>
  )
}
