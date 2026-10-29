import { missingBadgeCount } from '../../lib/mac-permissions'
import { SETTINGS_AREAS, type SettingsArea } from '../../lib/settings-areas'
import { useMacPermissionsStore } from '../../stores/macPermissions'

interface SettingsNavProps {
  currentArea: SettingsArea
  onSelectArea: (area: SettingsArea) => void
}

export function SettingsNav({ currentArea, onSelectArea }: SettingsNavProps) {
  const statuses = useMacPermissionsStore((s) => s.statuses)
  const missingCount = missingBadgeCount(statuses)

  const handleSubItemClick = (sectionId: string) => {
    const el = document.getElementById(sectionId)
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }
  }

  return (
    <nav className="settings-nav" aria-label="Settings areas">
      <div className="settings-nav-header">Settings</div>
      <div className="settings-nav-list">
        {SETTINGS_AREAS.map((area) => {
          const isOpen = area.id === currentArea
          const isPerm = area.id === 'permissions'
          const showBadge = isPerm && missingCount > 0

          return (
            <div key={area.id} className="settings-nav-group">
              <button
                type="button"
                className={`settings-nav-item ${isOpen ? 'active' : ''}`}
                onClick={() => onSelectArea(area.id)}
                aria-current={isOpen ? 'true' : undefined}
              >
                <span className="settings-nav-title">{area.title}</span>
                {showBadge && (
                  <span className="settings-badge" aria-label={`${missingCount} missing permissions`}>
                    {missingCount}
                  </span>
                )}
              </button>

              {isOpen && area.sections.length > 0 && (
                <div className="settings-nav-sublist">
                  {area.sections.map((sec) => (
                    <button
                      key={sec.id}
                      type="button"
                      className="settings-nav-subitem"
                      onClick={() => handleSubItemClick(sec.id)}
                    >
                      {sec.title}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )
        })}
      </div>
    </nav>
  )
}
