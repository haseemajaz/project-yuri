import {
  CARD_TITLE,
  macBridge,
  type MacPermissionKind,
} from '../lib/mac-permissions'
import { useMacPermissionsStore } from '../stores/macPermissions'
import { Icon } from './ui'

interface Props {
  onDismiss: (kind: MacPermissionKind) => void
}

export default function MacPermissionCard({ onDismiss }: Props) {
  const needs = useMacPermissionsStore((s) => s.needs)

  if (needs.length === 0) return null

  const handleFix = (kind: MacPermissionKind) => {
    void macBridge().openPrivacySettings?.(kind)
  }

  return (
    <div className="toasts mac-permissions-toasts" aria-live="polite">
      {needs.map((need) => {
        const titleId = `mac-perm-title-${need.kind}`
        const descId = `mac-perm-desc-${need.kind}`
        const title = CARD_TITLE[need.kind] || 'Permission needed'

        return (
          <div
            key={need.kind}
            className="toast approval mac-permission-card"
            role="alertdialog"
            aria-labelledby={titleId}
            aria-describedby={descId}
          >
            <Icon name="alert" />
            <div className="toast-main">
              <div className="toast-eyebrow">Yuri · needs a permission</div>
              <div className="toast-title" id={titleId}>
                {title}
              </div>
              <div className="toast-detail" id={descId}>
                {need.reason}
              </div>
              <div className="approval-actions">
                <button
                  type="button"
                  className="btn primary"
                  onClick={() => handleFix(need.kind)}
                >
                  Open System Settings
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => onDismiss(need.kind)}
                >
                  Not now
                </button>
              </div>
            </div>
          </div>
        )
      })}
    </div>
  )
}
