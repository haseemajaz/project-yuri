import { useEffect, type ReactNode } from 'react'
import { Icon } from '.'

/** A panel that slides in from the right over the stage — reading something
 *  without leaving the view behind it. Escape or ✕ closes it. */
export default function SidePanel({ open, title, subtitle, badge, actions, onClose, className, children }: {
  open: boolean; className?: string; title: string; subtitle?: string; badge?: string; actions?: ReactNode; onClose: () => void; children: ReactNode
}) {
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  return (
    <aside className={className ? `sidepanel ${className}` : 'sidepanel'} data-open={open} aria-hidden={!open} inert={!open} aria-label={title}>
      <header className="sidepanel-head">
        <div>
          {badge && <span className="sidepanel-badge">{badge}</span>}
          <h3>{title}</h3>
          {subtitle && <p className="sidepanel-sub">{subtitle}</p>}
        </div>
        <button type="button" className="iconbtn" onClick={onClose} aria-label="Close"><Icon name="close" size={14} /></button>
      </header>
      {actions && <div className="sidepanel-actions">{actions}</div>}
      <div className="sidepanel-body scrollarea">{children}</div>
    </aside>
  )
}
