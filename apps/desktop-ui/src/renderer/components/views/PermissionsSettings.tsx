import {
  GROUP_TITLES,
  macBridge,
  PERMISSION_ROWS,
  STATUS_LABEL,
  type AutomationTargets,
  type MacPermissionKind,
  type MacPermissionStatus,
  type PermissionRowDef,
} from '../../lib/mac-permissions'
import { useMacPermissions } from '../../hooks/useMacPermissions'
import { useMacPermissionsStore } from '../../stores/macPermissions'
import { Icon, Section } from '../ui'

export interface PermissionRowProps {
  kind: MacPermissionKind
  title?: string
  reason?: string
  status: MacPermissionStatus
  automation?: AutomationTargets | null
  onFix: (kind: MacPermissionKind) => void
  onTest?: (kind: MacPermissionKind) => void
}

export function PermissionRow({
  kind,
  title,
  reason,
  status,
  automation,
  onFix,
  onTest,
}: PermissionRowProps) {
  const rowDef = PERMISSION_ROWS.find((r) => r.kind === kind)
  const displayTitle = title ?? rowDef?.title ?? kind
  const displayReason = reason ?? rowDef?.reason ?? ''

  const toneClass =
    status === 'granted'
      ? 'ok'
      : status === 'missing'
        ? 'no'
        : 'unk'

  return (
    <div className="perm-row">
      <div className="perm-row-main">
        <span className="perm-row-title">{displayTitle}</span>
        {displayReason && <span className="perm-row-reason">{displayReason}</span>}
        {kind === 'automation' && automation && (
          <div className="perm-row-targets">
            <span>System Events: {STATUS_LABEL[automation.systemEvents]}</span>
            {automation.iterm !== 'not_needed' && (
              <span> · iTerm: {STATUS_LABEL[automation.iterm]}</span>
            )}
          </div>
        )}
      </div>

      <div className="perm-row-actions">
        <span className={`perm-status ${toneClass}`}>
          {STATUS_LABEL[status]}
        </span>
        {status === 'missing' && (
          <button
            type="button"
            className="btn primary perm-btn"
            onClick={() => onFix(kind)}
          >
            Fix
          </button>
        )}
        {kind === 'automation' && onTest && (
          <button
            type="button"
            className="btn perm-btn"
            onClick={() => onTest(kind)}
          >
            Test
          </button>
        )}
      </div>
    </div>
  )
}

export function PermissionsSettings() {
  const statuses = useMacPermissionsStore((s) => s.statuses)
  const automation = useMacPermissionsStore((s) => s.automation)
  const { refresh, testAutomation } = useMacPermissions()

  const handleFix = async (kind: MacPermissionKind) => {
    await macBridge().openPrivacySettings?.(kind)
    await refresh()
  }

  const handleTest = async (kind: MacPermissionKind) => {
    if (kind === 'automation') {
      await testAutomation()
    }
  }

  const groups: Array<{ key: 'needed' | 'control' | 'optional'; id: string; rows: readonly PermissionRowDef[] }> = [
    {
      key: 'needed',
      id: 'settings-perm-needed',
      rows: PERMISSION_ROWS.filter((r) => r.group === 'needed'),
    },
    {
      key: 'control',
      id: 'settings-perm-control',
      rows: PERMISSION_ROWS.filter((r) => r.group === 'control'),
    },
    {
      key: 'optional',
      id: 'settings-perm-optional',
      rows: PERMISSION_ROWS.filter((r) => r.group === 'optional'),
    },
  ]

  return (
    <div className="permissions-settings">
      <p className="fhint" style={{ marginTop: 0, marginBottom: 16 }}>
        Yuri can&apos;t grant these herself — Fix opens the right page in System Settings.
      </p>

      {groups.map((grp) => (
        <div key={grp.key} id={grp.id}>
          <Section title={GROUP_TITLES[grp.key]}>
            <div className="rows">
              {grp.rows.map((row) => {
                const status: MacPermissionStatus = statuses?.[row.kind] ?? 'unknown'
                return (
                  <PermissionRow
                    key={row.kind}
                    kind={row.kind}
                    title={row.title}
                    reason={row.reason}
                    status={status}
                    automation={row.kind === 'automation' ? automation : null}
                    onFix={handleFix}
                    onTest={handleTest}
                  />
                )
              })}
            </div>
          </Section>
        </div>
      ))}

      {/* The packaged app loads from file://; dev from the Vite server, where macOS judges another binary. */}
      {window.location.protocol !== 'file:' && (
        <p className="fhint dev-hint" style={{ marginTop: 12 }}>
          In development macOS judges the terminal or Electron, not Yuri.app.
        </p>
      )}
    </div>
  )
}
