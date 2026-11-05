import { useEffect } from 'react'
import { useUIStore } from '../../stores/ui'
import { useShowcaseStore } from '../../stores/showcase'
import type { DisplayState } from '../../stores/connection'
import Avatar from './Avatar'
import Satellites from './Satellites'
import TopBar from './TopBar'
import Home from './Home'
import Dock from './Dock'
import Doing from './Doing'
import SpendPanel from '../home/SpendPanel'
import RunDrawer from './RunDrawer'
import {
  ActivityView, ChatView, HarnessView, IntegrationsView, MemoryView, ModelsView, RoutinesView, SettingsView, TeamView, ToolsView, UsageView,
} from '../views'

/**
 * The stage: everything to the right of the rail. Every piece is absolutely
 * placed over the orb's canvas, which is the design's whole point — a view
 * appears BESIDE Yuri rather than replacing the space she occupies, so she is
 * never hidden and never has to be re-introduced.
 *
 * "Engaged" is derived, not stored twice: she yields the stage iff a view is
 * open (`view !== 'home'`). Focusing the composer deliberately does NOT move
 * her — typing to her is talking to her, and she should stay where you look.
 */
export interface StageProps {
  displayState: DisplayState
  screenSharingActive: boolean
  projectDirs: string[]
  onToggleConnection: () => void
  onStartScreenShare: () => void
  onStopScreenShare: () => void
  onSendText: (text: string) => void
  onCancelJob: (id: string) => void
  onOpenOpencode: (sessionId?: string, directory?: string) => void
  onOpenTerminal: (sessionId: string, directory?: string) => void
  onUpdateAgents: (agents: Record<string, { enabled?: boolean; model?: string }>) => void
  onAgyHook: (action: 'get' | 'install' | 'remove') => void
  onUpdateProjectDirs: (dirs: string[]) => void
  onUpdateEngagement: Parameters<typeof SettingsView>[0]['onUpdateEngagement']
  onUpdateSettings: Parameters<typeof SettingsView>[0]['onUpdateSettings']
  /** Generic sender for views that speak the daemon contract directly. */
  onSend: (msg: Record<string, unknown>) => void
  onMcpRestartServer: (name: string) => void
  onMcpRemoveServer: (name: string) => void
  onMcpReload: () => void
  onUpdateModels: Parameters<typeof ModelsView>[0]['onUpdate']
  onRequestAvailableModels: () => void
  onAddGeminiKey: (key: string) => void
  onRemoveGeminiKey: (index: number) => void
  /** Reopen the daemon link now (it also retries on its own, with backoff). */
  onRetryLink: () => void
}

export default function Stage(props: StageProps) {
  const view = useUIStore((s) => s.view)
  const goHome = useUIStore((s) => s.goHome)

  const isShowcaseDocked = useShowcaseStore((s) => s.isOpen && s.displayMode === 'docked')
  const panelOpen = view !== 'home' || isShowcaseDocked
  const engaged = panelOpen

  // If a rail view opens while showcase is docked, minimize showcase so they don't collide
  useEffect(() => {
    if (view !== 'home' && isShowcaseDocked) {
      useShowcaseStore.getState().minimize()
    }
  }, [view, isShowcaseDocked])

  const toggleScreenShare = () =>
    props.screenSharingActive ? props.onStopScreenShare() : props.onStartScreenShare()

  return (
    <main className="stage">
      <Avatar engaged={engaged} />
      <Satellites />

      <TopBar
        displayState={props.displayState}
        screenSharingActive={props.screenSharingActive}
        onToggleConnection={props.onToggleConnection}
        onToggleScreenShare={toggleScreenShare}
      />

      <Doing />

      {/* The panel stays mounted so its open/close transition can run. Rendering
          it only when open would make a view appear with no transition and
          vanish with none. */}
      <section className="vpanel" data-view={view} data-open={panelOpen} aria-hidden={!panelOpen}>
        <button
          type="button" className="vpanel-close" onClick={goHome}
          aria-label="Close and return to Yuri"
        >
          ✕
        </button>

        {/* Only the body scrolls, so the ✕ and each view's header stay put. */}
        <div className="vpanel-body scrollarea">
          {view === 'chat' && <ChatView send={props.onSend} />}
          {view === 'memory' && <MemoryView onSend={props.onSend} onRetry={props.onRetryLink} />}
          {view === 'tools' && (
            <ToolsView
              onUpdateAgents={props.onUpdateAgents}
              onAgyHook={props.onAgyHook}
              onOpenOpencode={() => props.onOpenOpencode()}
              onReload={props.onMcpReload}
              onRestartServer={props.onMcpRestartServer}
              onRemoveServer={props.onMcpRemoveServer}
            />
          )}
          {view === 'integrations' && <IntegrationsView onSend={props.onSend} />}
          {view === 'routines' && <RoutinesView onSend={props.onSend} />}
          {view === 'team' && <TeamView onSend={props.onSend} projectDirs={props.projectDirs} />}
          {view === 'activity' && <ActivityView onSend={props.onSend} />}
          {view === 'usage' && <UsageView />}
          {view === 'models' && (
            <ModelsView
              onUpdate={props.onUpdateModels}
              onRequestAvailable={props.onRequestAvailableModels}
              onAddKey={props.onAddGeminiKey}
              onRemoveKey={props.onRemoveGeminiKey}
            />
          )}
          {view === 'settings' && (
            <SettingsView
              projectDirs={props.projectDirs}
              onUpdateProjectDirs={props.onUpdateProjectDirs}
              onUpdateEngagement={props.onUpdateEngagement}
              onUpdateSettings={props.onUpdateSettings}
              onSend={props.onSend}
            />
          )}
          {view === 'harness' && <HarnessView onSend={props.onSend} />}
        </div>
      </section>

      <Home
        away={engaged}
        displayState={props.displayState}
        screenSharing={props.screenSharingActive}
        onSend={props.onSend}
        onSendText={props.onSendText}
      />

      {/* The orb is a canvas with pointer-events off, so returning home by
          clicking her needs a real control over where she sits. It is only
          hittable while she is in the corner. */}
      <button
        type="button"
        className="orbhome"
        data-shown={engaged}
        onClick={goHome}
        aria-label="Back to Yuri"
        tabIndex={engaged ? 0 : -1}
      >
        <span>Yuri</span>
      </button>

      <SpendPanel onSend={props.onSend} />
      <RunDrawer onSend={props.onSend} />

      <Dock displayState={props.displayState} onSendText={props.onSendText} onCancelJob={props.onCancelJob} onOpenOpencode={props.onOpenOpencode} onOpenTerminal={props.onOpenTerminal} />
    </main>
  )
}
