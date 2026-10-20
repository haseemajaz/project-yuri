import type { NotchHost } from './host'
import { AlertPicker, ShortcutField } from './NotchSettingsView'

/** Shown once, the first time the notch is on: where she lives now and how to reach her. */
export function FirstRunCard({ host }: { host: NotchHost }) {
  return (
    <div className="notch-firstrun" role="region" aria-label="Welcome to the notch">
      <div className="notch-firstrun-title">Yuri lives here now</div>
      <p>
        Hover the notch or press the shortcut to open her. She stays quiet up here and lights up
        only when something needs you.
      </p>
      <div className="notch-opt">
        <div>Shortcut</div>
        <ShortcutField host={host} />
      </div>
      <div className="notch-opt">
        <div>Alerts</div>
        <AlertPicker value={host.settings.alerts} onChange={(a) => { void host.setSettings({ alerts: a }) }} />
      </div>
      <button type="button" className="notch-btn pri" onClick={() => { void host.setSettings({ setupDone: true }) }}>Done</button>
    </div>
  )
}
