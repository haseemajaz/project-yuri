import { useCallback, useEffect, useRef, useState } from 'react'
import { Rail, Stage } from './shell'
import ErrorToaster from './ErrorToaster'
import ApprovalToasts from './ApprovalToasts'
import PushedModal from './PushedModal'
import SetupGate, { useSetupNeeded } from './setup/SetupGate'
import { useConnectionStore, type DisplayState } from '../stores/connection'
import { useEngagementStore, type EngagementConfig } from '../stores/engagement'
import type { SettingsUpdate } from '../stores/settings'
import type { ModelsConfig } from '../stores/models'
import { useDaemonSocket } from '../hooks/useDaemonSocket'
import { useScreenShare } from '../hooks/useScreenShare'
import { useWakeWordSync } from '../hooks/useWakeWordSync'
import { useSharedSession } from '../hooks/useSharedSession'
import { subscribeMicMuted } from '../lib/mute'
import { useSetupStore, type Permission } from '../stores/setup'

/**
 * The dashboard window: rail | stage.
 *
 * This owns the daemon socket, the screen-capture loop and the shared-session
 * wiring, and hands the stage nothing but callbacks — so the whole visual shell
 * (Stage and everything under it) stays free of transport concerns.
 */

/**
 * Cheap frame-difference check on a 16×16 thumbnail. The screen is usually
 * still, and sending an identical frame is a Gemini request spent on nothing.
 */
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
    if (rDiff > threshold || gDiff > threshold || bDiff > threshold) changedPixels++
  }
  return changedPixels / (totalChecked / 4) > 0.045
}

export default function Dashboard() {
  const status = useConnectionStore((s) => s.status)
  const daemonState = useConnectionStore((s) => s.daemonState)

  const [projectDirs, setProjectDirs] = useState<string[]>([])

  // The same accessor the tray uses. Hardcoding 9600 here meant a daemon moved
  // with YURI_PORT was reachable from the tray and not from this window.
  const daemonPort = (window as any).yuri?.getDaemonPort
    ? (window as any).yuri.getDaemonPort()
    : 9600
  const daemon = useDaemonSocket(daemonPort, setProjectDirs)
  const screenShare = useScreenShare()

  // The wake-word engine is hosted in the tray window; this window is the
  // control surface — it owns the settings UI and mirrors live engine status.
  useWakeWordSync('control')

  // Share one live session with the tray window: mirror its state, route
  // control to it.
  const { sharedConnect, sharedDisconnect } = useSharedSession(daemon.connect, daemon.disconnect)

  // Mute is shared across windows, and either one can set it.
  useEffect(subscribeMicMuted, [])

  // ---- first-run setup -----------------------------------------------------
  const setupNeeded = useSetupNeeded()
  const hasKey = useSetupStore((s) => s.hasKey)
  const setDaemonStatus = useSetupStore((s) => s.setDaemonStatus)
  const setMicPermission = useSetupStore((s) => s.setMicPermission)
  const setScreenPermission = useSetupStore((s) => s.setScreenPermission)

  // Readiness has two halves and neither is on the daemon socket. The key comes
  // from config.json via the main process; the permissions come from the OS.
  // Deliberately NOT asked over the socket: the daemon starts a Live session for
  // any client once a key exists, so merely checking would spend voice quota and
  // take the microphone on every launch.
  useEffect(() => {
    const api = (window as any).yuri
    if (!api?.getSetupState) return
    void (async () => {
      setDaemonStatus(await api.getSetupState())
      setMicPermission((await api.getMediaPermission?.('microphone')) as Permission)
      setScreenPermission((await api.getMediaPermission?.('screen')) as Permission)
    })()
  }, [setDaemonStatus, setMicPermission, setScreenPermission])

  // Verifying and saving a key DO need the daemon, so open a key-less socket
  // while the gate is up. Gated on hasKey === false specifically: that is exactly
  // when the daemon will NOT start a Live session, so it costs no voice quota.
  // (A mic-only problem needs no daemon at all, so it does not open one.)
  useEffect(() => {
    if (hasKey !== false) return
    if (useConnectionStore.getState().status === 'disconnected') daemon.connect({ audio: false })
  }, [hasKey, daemon])

  // Setup just finished: swap the key-less socket for a real session so Yuri can
  // actually hear them. Only when the gate was genuinely up — an install that was
  // already fine must not start listening unbidden on launch.
  const gateWasShown = useRef(false)
  if (setupNeeded) gateWasShown.current = true

  useEffect(() => {
    if (hasKey === null || setupNeeded || !gateWasShown.current) return
    daemon.disconnect()
    sharedConnect()
  }, [hasKey, setupNeeded, daemon, sharedConnect])

  // ---- the screen-capture loop -------------------------------------------
  useEffect(() => {
    const ss = screenShare
    const ds = daemon
    if (
      !ss.screenSharingActive ||
      ss.screenAnalysisPaused ||
      !ss.hiddenVideoRef.current ||
      !ss.hiddenCanvasRef.current
    ) return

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
          if (!isFrameSignificantlyDifferent(currentData, ss.previousImageDataRef.current, 12)) return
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

  // ---- callbacks ---------------------------------------------------------
  const handleUpdateProjectDirs = useCallback((dirs: string[]) => {
    daemon.sendRawJSON({ type: 'update_project_dirs', dirs })
    setProjectDirs(dirs)
  }, [daemon])

  const handleUpdateEngagement = useCallback((config: EngagementConfig) => {
    daemon.sendRawJSON({ type: 'update_engagement', config })
    useEngagementStore.getState().setConfig(config)
  }, [daemon])

  // The daemon validates and answers with settings_config, which the store takes;
  // nothing is applied optimistically, so a rejected field is never shown as saved.
  const handleUpdateSettings = useCallback((settings: SettingsUpdate) => {
    daemon.sendRawJSON({ type: 'update_settings', settings })
  }, [daemon])

  const handleToggleConnection = useCallback(() => {
    if (status === 'disconnected') {
      sharedConnect()
    } else {
      sharedDisconnect()
      screenShare.stopScreenShare()
    }
  }, [status, sharedConnect, sharedDisconnect, screenShare])

  const handleUpdateModels = useCallback((config: ModelsConfig) => {
    daemon.sendRawJSON({ type: 'update_models', config })
  }, [daemon])

  const isScreenActive = screenShare.screenSharingActive && !screenShare.screenAnalysisPaused

  let displayState: DisplayState
  if (status === 'disconnected') displayState = 'disconnected'
  else if (status === 'connecting') displayState = 'connecting'
  else if (isScreenActive && daemonState === 'listening') displayState = 'watching'
  else if (daemonState === 'speaking') displayState = 'speaking'
  else displayState = 'listening'

  return (
    <div className="shell">
      <Rail />
      <Stage
        displayState={displayState}
        screenSharingActive={screenShare.screenSharingActive}
        screenAnalysisPaused={screenShare.screenAnalysisPaused}
        visionProcessing={screenShare.visionProcessing}
        screenShareError={screenShare.screenShareError}
        daemonState={daemonState}
        projectDirs={projectDirs}
        onToggleConnection={handleToggleConnection}
        onStartScreenShare={screenShare.startScreenShare}
        onStopScreenShare={screenShare.stopScreenShare}
        onToggleScreenPause={() => screenShare.setScreenAnalysisPaused(!screenShare.screenAnalysisPaused)}
        onSendText={daemon.sendTextMessage}
        onCancelJob={(id: string) => daemon.sendRawJSON({ type: 'cancel_job', id })}
        onUpdateAgents={(agents) => daemon.sendRawJSON({ type: 'update_agents', agents })}
        onOpenOpencode={(sessionId?: string, directory?: string) => daemon.sendRawJSON({ type: 'open_opencode', sessionId, directory })}
        onUpdateProjectDirs={handleUpdateProjectDirs}
        onUpdateEngagement={handleUpdateEngagement}
        onUpdateSettings={handleUpdateSettings}
        onMcpAddServer={daemon.mcpAddServer}
        onSend={daemon.sendRawJSON}
        onMcpRestartServer={daemon.mcpRestartServer}
        onMcpRemoveServer={daemon.mcpRemoveServer}
        onMcpReload={daemon.mcpReload}
        onRequestConversations={() => daemon.sendRawJSON({ type: 'get_conversations' })}
        onUpdateModels={handleUpdateModels}
        onRequestAvailableModels={() => daemon.sendRawJSON({ type: 'get_available_models' })}
        onAddGeminiKey={(key: string) => daemon.sendRawJSON({ type: 'add_gemini_key', key })}
        onRemoveGeminiKey={(index: number) => daemon.sendRawJSON({ type: 'remove_gemini_key', index })}
      />

      {setupNeeded && (
        <SetupGate
          onVerifyKey={(key) => daemon.sendRawJSON({ type: 'verify_gemini_key', key })}
          onSaveKey={(key) => {
            daemon.sendRawJSON({ type: 'add_gemini_key', key })
            // The daemon persists it; reflect it locally so the gate closes
            // without waiting for a round trip it may not send to a key-less socket.
            setDaemonStatus({ hasKey: true, keyCount: 1 })
          }}
          onDownloadModel={() => daemon.sendRawJSON({ type: 'download_speaker_model' })}
        />
      )}

      {/* One stack: approvals (they block work) above problems. */}
      <div className="toaststack">
        <ApprovalToasts
          onReply={(id, reply) => daemon.sendRawJSON({ type: 'permission_reply', id, reply })}
          onOpen={(sessionId, directory) => daemon.sendRawJSON({ type: 'open_opencode', sessionId, directory })}
        />
        <ErrorToaster />
      </div>
      <PushedModal />
    </div>
  )
}
