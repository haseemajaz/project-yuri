import { useState, useEffect, useRef, useCallback } from 'react'
import { BackgroundEffects, CorePanel } from './core'
import { Header } from './header'
import { TabNavigation, UtilitiesPanel, IntelligencePanel } from './sidebar'
import { SettingsModal, GenericModal, ActivityLogModal, ChatHistoryModal, UsageModal, ModelsModal } from './modals'
import ErrorToaster from './ErrorToaster'
import ToolActivityBanner from './ToolActivityBanner'
import { useConnectionStore, type DisplayState } from '../stores/connection'
import { useConversationStore } from '../stores/conversation'
import { useAudioStore } from '../stores/audio'
import { useToolsStore } from '../stores/tools'
import { useUIStore } from '../stores/ui'
import { useMemoryStore } from '../stores/memory'
import { useSearchStore } from '../stores/search'
import { useMCPServersStore } from '../stores/mcp-servers'
import { useEngagementStore, type EngagementConfig } from '../stores/engagement'
import { useDaemonSocket } from '../hooks/useDaemonSocket'
import { useScreenShare } from '../hooks/useScreenShare'
import { useWakeWordSync } from '../hooks/useWakeWordSync'
import { useSharedSession } from '../hooks/useSharedSession'

interface Reminder {
  id: string
  text: string
  fireTime: Date
  active: boolean
}

function isFrameSignificantlyDifferent(
  currImgData: ImageData,
  prevImgData: ImageData,
  threshold = 12,
): boolean {
  const data1 = currImgData.data
  const data2 = prevImgData.data
  let changedPixels = 0
  const totalChecked = data1.length / 4
  for (let i = 0; i < data1.length; i += 16) {
    const rDiff = Math.abs(data1[i] - data2[i])
    const gDiff = Math.abs(data1[i + 1] - data2[i + 1])
    const bDiff = Math.abs(data1[i + 2] - data2[i + 2])
    if (rDiff > threshold || gDiff > threshold || bDiff > threshold) {
      changedPixels++
    }
  }
  const ratio = changedPixels / (totalChecked / 4)
  return ratio > 0.045
}

export default function YuriInterface() {
  const status = useConnectionStore((s) => s.status)
  const daemonState = useConnectionStore((s) => s.daemonState)
  const error = useConnectionStore((s) => s.error)
  const clearError = useConnectionStore((s) => s.clearError)

  const userTranscript = useConversationStore((s) => s.userTranscript)
  const yuriTranscript = useConversationStore((s) => s.yuriTranscript)
  const setUserTranscript = useConversationStore((s) => s.setUserTranscript)
  const setYuriTranscript = useConversationStore((s) => s.setYuriTranscript)

  const selectedVoice = useAudioStore((s) => s.selectedVoice)
  const setSelectedVoice = useAudioStore((s) => s.setSelectedVoice)
  const micFilterEcho = useAudioStore((s) => s.micFilterEcho)
  const setMicFilterEcho = useAudioStore((s) => s.setMicFilterEcho)
  const micFilterNoise = useAudioStore((s) => s.micFilterNoise)
  const setMicFilterNoise = useAudioStore((s) => s.setMicFilterNoise)
  const micFilterGain = useAudioStore((s) => s.micFilterGain)
  const setMicFilterGain = useAudioStore((s) => s.setMicFilterGain)
  const wakeWordEnabled = useAudioStore((s) => s.wakeWordEnabled)
  const setWakeWordEnabled = useAudioStore((s) => s.setWakeWordEnabled)
  const wakeWordStatus = useAudioStore((s) => s.wakeWordStatus)
  const wakeWordError = useAudioStore((s) => s.wakeWordError)

  const logs = useToolsStore((s) => s.logs)
  const memories = useMemoryStore((s) => s.memories)
  const modal = useUIStore((s) => s.modal)
  const closeModal = useUIStore((s) => s.closeModal)

  const addMemory = useMemoryStore((s) => s.addMemory)
  const deleteMemory = useMemoryStore((s) => s.deleteMemory)
  const purgeMemories = useMemoryStore((s) => s.purgeMemories)
  const mcpServers = useMCPServersStore((s) => s.servers)

  const [currentTime, setCurrentTime] = useState(new Date())
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [projectDirs, setProjectDirs] = useState<string[]>([])

  const daemon = useDaemonSocket(9600, setProjectDirs)
  const screenShare = useScreenShare()
  const [showActivity, setShowActivity] = useState(false)
  const [showUsage, setShowUsage] = useState(false)
  const [showModels, setShowModels] = useState(false)
  const [showChat, setShowChat] = useState(false)
  const [activeTab, setActiveTab] = useState<'core' | 'utilities' | 'intelligence'>('core')
  const [reminders, setReminders] = useState<Reminder[]>([])

  const userTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const yuriTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    const timer = setInterval(() => setCurrentTime(new Date()), 1000)
    return () => clearInterval(timer)
  }, [])

  useEffect(() => {
    if (userTranscript) {
      if (userTimeoutRef.current) clearTimeout(userTimeoutRef.current)
      userTimeoutRef.current = setTimeout(() => setUserTranscript(''), 6500)
    }
    return () => {
      if (userTimeoutRef.current) clearTimeout(userTimeoutRef.current)
    }
  }, [userTranscript, setUserTranscript])

  useEffect(() => {
    if (yuriTranscript) {
      if (yuriTimeoutRef.current) clearTimeout(yuriTimeoutRef.current)
      yuriTimeoutRef.current = setTimeout(() => setYuriTranscript(''), 6500)
    }
    return () => {
      if (yuriTimeoutRef.current) clearTimeout(yuriTimeoutRef.current)
    }
  }, [yuriTranscript, setYuriTranscript])

  useEffect(() => {
    const ss = screenShare
    const ds = daemon
    if (
      !ss.screenSharingActive ||
      ss.screenAnalysisPaused ||
      !ss.hiddenVideoRef.current ||
      !ss.hiddenCanvasRef.current
    )
      return

    const captureAndDeliver = () => {
      const video = ss.hiddenVideoRef.current
      const canvas = ss.hiddenCanvasRef.current
      if (!video || !canvas) return
      if (video.videoWidth === 0 || video.videoHeight === 0) return

      const maxLimit = 800
      const factor = Math.min(1, maxLimit / video.videoWidth)
      const width = Math.round(video.videoWidth * factor)
      const height = Math.round(video.videoHeight * factor)
      canvas.width = width
      canvas.height = height

      const ctx = canvas.getContext('2d')
      if (!ctx) return
      ctx.drawImage(video, 0, 0, width, height)

      const diffCanvas = document.createElement('canvas')
      diffCanvas.width = 16
      diffCanvas.height = 16
      const diffCtx = diffCanvas.getContext('2d')
      if (diffCtx) {
        diffCtx.drawImage(canvas, 0, 0, 16, 16)
        const currentData = diffCtx.getImageData(0, 0, 16, 16)
        if (ss.previousImageDataRef.current) {
          const different = isFrameSignificantlyDifferent(currentData, ss.previousImageDataRef.current, 12)
          if (!different) return
        }
        ss.previousImageDataRef.current = currentData
      }

      ss.setVisionProcessing(true)
      const base64JPEG = canvas.toDataURL('image/jpeg', 0.6).split(',')[1]
      ds.sendRawJSON({ type: 'video', data: base64JPEG })
      setTimeout(() => ss.setVisionProcessing(false), 350)
    }

    let intervalMs = 1000
    if (daemonState === 'listening') intervalMs = 600
    else if (daemonState === 'speaking') intervalMs = 1800

    const timer = setInterval(captureAndDeliver, intervalMs)
    return () => clearInterval(timer)
  }, [
    screenShare.screenSharingActive,
    screenShare.screenAnalysisPaused,
    screenShare.hiddenVideoRef,
    screenShare.hiddenCanvasRef,
    screenShare.previousImageDataRef,
    daemonState,
    daemon,
  ])

  // The wake-word engine is hosted in the mini (tray) window; this dashboard is the
  // control surface — it owns the settings UI and mirrors live engine status.
  useWakeWordSync('control')

  // Share one live session with the tray window: mirror its state, route control to it.
  const { sharedConnect, sharedDisconnect } = useSharedSession(daemon.connect, daemon.disconnect)

  const handleUpdateProjectDirs = useCallback((dirs: string[]) => {
    daemon.sendRawJSON({ type: 'update_project_dirs', dirs })
    setProjectDirs(dirs)
  }, [daemon])

  const engagementConfig = useEngagementStore((s) => s.config)
  const handleUpdateEngagement = useCallback((config: EngagementConfig) => {
    daemon.sendRawJSON({ type: 'update_engagement', config })
    useEngagementStore.getState().setConfig(config)
  }, [daemon])

  const handleToggleClick = useCallback(() => {
    if (status === 'disconnected') {
      sharedConnect()
    } else {
      sharedDisconnect()
      screenShare.stopScreenShare()
    }
  }, [status, sharedConnect, sharedDisconnect, screenShare])

  const handleDisconnect = useCallback(() => {
    sharedDisconnect()
    screenShare.stopScreenShare()
  }, [sharedDisconnect, screenShare])

  const isScreenActive = screenShare.screenSharingActive && !screenShare.screenAnalysisPaused

  let displayState: DisplayState
  if (status === 'disconnected') displayState = 'disconnected'
  else if (status === 'connecting') displayState = 'connecting'
  else if (isScreenActive && daemonState === 'listening') displayState = 'watching'
  else if (daemonState === 'speaking') displayState = 'speaking'
  else displayState = 'listening'

  return (
    <div className="w-full h-screen max-h-screen flex flex-col justify-between py-4 px-4 relative overflow-hidden bg-[#050508] select-none text-white font-sans">
      <BackgroundEffects displayState={displayState} isScreenActive={isScreenActive} />
      <ErrorToaster />

      <Header
        displayState={displayState}
        screenSharingActive={screenShare.screenSharingActive}
        selectedVoice={selectedVoice}
        memoriesCount={memories.length}
        onDisconnect={handleDisconnect}
        onChatClick={() => setShowChat(true)}
        onActivityClick={() => setShowActivity(true)}
        onUsageClick={() => setShowUsage(true)}
        onModelsClick={() => setShowModels(true)}
        onSettingsClick={() => setSettingsOpen(true)}
      />

      <TabNavigation activeTab={activeTab} onTabChange={setActiveTab} />

      <ToolActivityBanner />

      <div className="flex-1 w-full max-w-7xl mx-auto grid grid-cols-1 lg:grid-cols-12 gap-5 my-3 overflow-hidden relative z-10">
        <UtilitiesPanel
          currentTime={currentTime}
          screenSharingActive={screenShare.screenSharingActive}
          screenAnalysisPaused={screenShare.screenAnalysisPaused}
          visionProcessing={screenShare.visionProcessing}
          screenShareError={screenShare.screenShareError}
          daemonState={daemonState}
          memories={memories}
          onStartScreenShare={screenShare.startScreenShare}
          onStopScreenShare={screenShare.stopScreenShare}
          onToggleScreenPause={() => screenShare.setScreenAnalysisPaused(!screenShare.screenAnalysisPaused)}
          show={activeTab === 'utilities'}
        />

        <CorePanel
          displayState={displayState}
          userTranscript={userTranscript}
          yuriTranscript={yuriTranscript}
          error={error}
          wakeWordEnabled={wakeWordEnabled}
          show={activeTab === 'core'}
          onToggle={handleToggleClick}
          onClearError={clearError}
          onSendText={daemon.sendTextMessage}
        />

        <IntelligencePanel
          servers={mcpServers}
          logs={logs}
          mcpRefreshServers={!!daemon.mcpRefreshServers}
          onMcpReload={daemon.mcpReload}
          show={activeTab === 'intelligence'}
        />
      </div>

      <SettingsModal
        isOpen={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        selectedVoice={selectedVoice}
        onVoiceSelect={setSelectedVoice}
        displayState={displayState}
        micFilterEcho={micFilterEcho}
        micFilterNoise={micFilterNoise}
        micFilterGain={micFilterGain}
        onToggleEcho={setMicFilterEcho}
        onToggleNoise={setMicFilterNoise}
        onToggleGain={setMicFilterGain}
        wakeWordEnabled={wakeWordEnabled}
        onToggleWakeWord={setWakeWordEnabled}
        wakeWordStatus={wakeWordStatus}
        wakeWordError={wakeWordError}
        memories={memories}
        onMemoryAdd={(item) => addMemory(item)}
        onMemoryDelete={deleteMemory}
        onMemoryPurge={purgeMemories}
        mcpServers={mcpServers}
        onMcpAddServer={daemon.mcpAddServer}
        onMcpRestartServer={daemon.mcpRestartServer}
        onMcpRemoveServer={daemon.mcpRemoveServer}
        projectDirs={projectDirs}
        onUpdateProjectDirs={handleUpdateProjectDirs}
        engagementConfig={engagementConfig}
        onUpdateEngagement={handleUpdateEngagement}
      />

      <ActivityLogModal
        isOpen={showActivity}
        onClose={() => setShowActivity(false)}
      />

      <UsageModal
        isOpen={showUsage}
        onClose={() => setShowUsage(false)}
      />

      <ModelsModal
        isOpen={showModels}
        onClose={() => setShowModels(false)}
        onUpdate={(config) => daemon.sendRawJSON({ type: 'update_models', config })}
        onRequestAvailable={() => daemon.sendRawJSON({ type: 'get_available_models' })}
        onAddKey={(key) => daemon.sendRawJSON({ type: 'add_gemini_key', key })}
        onRemoveKey={(index) => daemon.sendRawJSON({ type: 'remove_gemini_key', index })}
      />

      <ChatHistoryModal
        isOpen={showChat}
        onClose={() => setShowChat(false)}
        onRequest={() => daemon.sendRawJSON({ type: 'get_conversations' })}
      />

      <GenericModal
        isOpen={modal.isOpen}
        onClose={closeModal}
        title={modal.title}
        type={modal.type}
        content={modal.content}
      />
    </div>
  )
}