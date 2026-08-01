import { useUIStore } from '../stores/ui'
import { useMemoryStore } from '../stores/memory'
import { useEffect, useRef, useCallback } from 'react'
import { PlaybackQueue, AudioStreamer, UtteranceSegmenter } from '../lib/audio'
import { useConnectionStore } from '../stores/connection'
import { useConversationStore } from '../stores/conversation'
import { useEngagementStore } from '../stores/engagement'
import { useToolsStore } from '../stores/tools'
import { useAudioStore } from '../stores/audio'
import { useMCPServersStore } from '../stores/mcp-servers'
import { useActivityStore } from '../stores/activity'
import { useChatHistoryStore } from '../stores/chat-history'
import { useUsageStore } from '../stores/usage'
import { useModelsStore } from '../stores/models'

type ProjectDirsCallback = (dirs: string[]) => void;

export function useDaemonSocket(port = 9600, onProjectDirs?: ProjectDirsCallback) {
  const wsRef = useRef<WebSocket | null>(null)
  const streamerRef = useRef<AudioStreamer | null>(null)
  const segmenterRef = useRef<UtteranceSegmenter | null>(null)
  const pbQueueRef = useRef<PlaybackQueue | null>(null)
  /** Timestamp of Yuri's most recent output audio chunk — for half-duplex echo suppression. */
  const lastModelAudioAtRef = useRef(0)

  const setStatus = useConnectionStore((s) => s.setStatus)
  const setDaemonState = useConnectionStore((s) => s.setDaemonState)
  const setError = useConnectionStore((s) => s.setError)
  const setUserTranscript = useConversationStore((s) => s.setUserTranscript)
  const setYuriTranscript = useConversationStore((s) => s.setYuriTranscript)
  const setAnalyserData = useAudioStore((s) => s.setAnalyserData)
  const addLog = useToolsStore((s) => s.addLog)
  const updateLog = useToolsStore((s) => s.updateLog)
  const setMemories = useMemoryStore((s) => s.setMemories)

  const setMCPServers = useMCPServersStore((s) => s.setServers)
  const removeMCPServer = useMCPServersStore((s) => s.removeServer)

  const addMemory = useCallback((key: string, value: string) => {
    const stored = localStorage.getItem('yuri_memories') || '[]'
    const list = JSON.parse(stored)
    list.push({ key, value, timestamp: new Date().toISOString() })
    localStorage.setItem('yuri_memories', JSON.stringify(list))
  }, [])

  const connect = useCallback(() => {
    if (wsRef.current) return
    setStatus('connecting')

    const ws = new WebSocket(`ws://localhost:${port}`)
    wsRef.current = ws

    // Tell the daemon this window is focused → it owns mic + voice for the shared session.
    const claimSession = () => {
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ type: 'claim_session' }))
      }
    }

    ws.onopen = async () => {
      setStatus('connected')
      try {
        const outCtx = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 24000 })
        const pbQueue = new PlaybackQueue()
        pbQueue.init(outCtx)
        pbQueueRef.current = pbQueue

        // Segment mic audio into discrete utterances and let the daemon decide
        // whether each is addressed to Yuri (engagement gate), instead of
        // streaming continuous audio that Gemini would auto-answer.
        const segmenter = new UtteranceSegmenter((base64Utterance) => {
          if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
            wsRef.current.send(JSON.stringify({ type: 'utterance', data: base64Utterance }))
          }
        })
        segmenterRef.current = segmenter

        const streamer = new AudioStreamer()
        await streamer.start((base64PCM) => {
          // Half-duplex: ignore the mic while Yuri is speaking (and for a short tail after) so
          // her own voice — which slips past browser echo-cancellation — is never segmented into
          // an utterance that barges in on her current turn (she'd interrupt herself + repeat).
          const pb = pbQueueRef.current
          if (pb?.isPlaying || Date.now() - lastModelAudioAtRef.current < 600) {
            segmenterRef.current?.reset()
            return
          }
          segmenterRef.current?.push(base64PCM)
        }, {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        })
        streamerRef.current = streamer

        const updateAnalyser = () => {
          const pb = pbQueueRef.current
          const st = streamerRef.current
          // While Yuri is speaking, visualize her output; otherwise visualize the mic (user speaking).
          // (pb.analyser always exists, so gate on isPlaying — else the mic wave never shows.)
          if (pb?.isPlaying && pb.analyser) {
            const data = new Uint8Array(pb.analyser.frequencyBinCount)
            pb.analyser.getByteFrequencyData(data)
            setAnalyserData(Array.from(data))
          } else if (st?.analyser) {
            const data = new Uint8Array(st.analyser.frequencyBinCount)
            st.analyser.getByteFrequencyData(data)
            setAnalyserData(Array.from(data))
          }
          if (wsRef.current) requestAnimationFrame(updateAnalyser)
        }
        requestAnimationFrame(updateAnalyser)
      } catch (err: any) {
        console.error('[Yuri] Mic startup failed:', err)
        setError(`Microphone error: ${err.message || err}`)
        ws.close()
      }

      ws.send(JSON.stringify({ type: 'mcp_get_servers' }))
      // Claim audio ownership for this window (one shared session; focused window owns mic+voice).
      ws.send(JSON.stringify({ type: 'claim_session' }))
      window.addEventListener('focus', claimSession)
    }

    ws.onmessage = (event) => {
      try {
        const payload = JSON.parse(event.data)
        switch (payload.type) {
          case 'status':
            setDaemonState(payload.state)
            break
          case 'audio':
            setDaemonState('speaking')
            lastModelAudioAtRef.current = Date.now()
            pbQueueRef.current?.playChunk(payload.data)
            break
          case 'interrupted':
            pbQueueRef.current?.stopAll()
            setDaemonState('listening')
            break
          case 'model_transcription':
            setDaemonState('speaking')
            setYuriTranscript((prev) => (prev ? prev + ' ' + payload.text : payload.text))
            setUserTranscript('')
            break
          case 'user_transcription':
            setDaemonState('listening')
            if (payload.typed) {
              // Typed composer message (broadcast to all windows): replace, don't
              // append — the sending window already echoed it optimistically.
              setUserTranscript(payload.text)
            } else {
              setUserTranscript((prev) => (prev ? prev + ' ' + payload.text : payload.text))
            }
            setYuriTranscript('')
            break
          case 'engagement':
            useConversationStore.getState().setEngagement(payload.state === 'engaged' ? 'engaged' : 'passive')
            break
          case 'person':
            useConversationStore.getState().setCurrentSpeaker({
              id: payload.id,
              displayName: payload.displayName ?? null,
              isNew: !!payload.isNew,
            })
            break
          case 'engagement_config':
            if (payload.config) useEngagementStore.getState().setConfig(payload.config)
            break
                    case 'backend_tool_start':
            addLog({
              id: payload.call.id,
              name: payload.call.name,
              args: payload.call.args,
              timestamp: Date.now(),
              status: 'pending'
            })
            break
          case 'backend_tool_end':
            updateLog(payload.id, {
              status: payload.success ? 'success' : 'failed',
              result: payload.result,
              endedAt: Date.now(),
            })
            break
          case 'tool_call': {
            // Browser tools run in the renderer and send no end event — log start + finish here
            // so they show in the activity banner like backend tools.
            const c = payload.call
            addLog({ id: c.id, name: c.name, args: c.args || {}, timestamp: Date.now(), status: 'pending' })
            handleToolCall(c, ws).finally(() =>
              updateLog(c.id, { status: 'success', endedAt: Date.now() }),
            )
            break
          }
                    case 'memory_sync':
            if (setMemories && payload.memories) {
              setMemories(payload.memories.map((m: any) => ({
                key: m.key,
                value: m.content || m.value,
                timestamp: m.timestamp
              })));
            }
            break;
          case 'project_dirs':
            if (payload.dirs && onProjectDirs) {
              onProjectDirs(payload.dirs);
            }
            break;
          case 'project_dirs_updated':
            if (payload.dirs && onProjectDirs) {
              onProjectDirs(payload.dirs);
            }
            break;
          case 'mcp_servers_update':
            if (payload.servers) {
              setMCPServers(payload.servers);
            }
            break;
          case 'activity':
            if (payload.event) useActivityStore.getState().upsertEvent(payload.event);
            break;
          case 'activity_snapshot':
            if (payload.events) useActivityStore.getState().setSnapshot(payload.events);
            break;
          case 'conversations':
            if (payload.conversations) useChatHistoryStore.getState().setSessions(payload.conversations);
            break;
          case 'usage_snapshot':
            if (payload.snapshot) useUsageStore.getState().setSnapshot(payload.snapshot);
            break;
          case 'usage_update':
            if (payload.entry) useUsageStore.getState().upsertEntry(payload.entry);
            break;
          case 'models_config':
            if (payload.config) useModelsStore.getState().setConfig(payload.config);
            break;
          case 'available_models':
            if (payload.models) useModelsStore.getState().setAvailable(payload.models);
            break;
          case 'notify':
            // Background-job completion etc. — surface a desktop notification even when in the tray.
            try {
              if (typeof Notification !== 'undefined') {
                if (Notification.permission === 'granted') {
                  new Notification(payload.title || 'Yuri', { body: payload.body || '' });
                } else if (Notification.permission !== 'denied') {
                  Notification.requestPermission().then((p) => {
                    if (p === 'granted') new Notification(payload.title || 'Yuri', { body: payload.body || '' });
                  });
                }
              }
            } catch (e) { console.error('[Yuri] notify failed:', e); }
            break;
          case 'mcp_server_removed':
            if (payload.name) {
              removeMCPServer(payload.name);
            }
            break;
          case 'error':
            setError(payload.message)
            disconnect()
            break
        }
      } catch (err) {
        console.error('[Yuri] Message parse error:', err)
      }
    }

    ws.onclose = () => {
      window.removeEventListener('focus', claimSession)
      disconnect()
    }

    ws.onerror = () => {
      window.removeEventListener('focus', claimSession)
      setError('Connection error')
      disconnect()
    }
  }, [port])

  const disconnect = useCallback(() => {
    if (streamerRef.current) {
      streamerRef.current.stop()
      streamerRef.current = null
    }
    if (segmenterRef.current) {
      segmenterRef.current.reset()
      segmenterRef.current = null
    }
    if (pbQueueRef.current) {
      pbQueueRef.current.stopAll()
      pbQueueRef.current = null
    }
    if (wsRef.current) {
      if (wsRef.current.readyState === WebSocket.OPEN || wsRef.current.readyState === WebSocket.CONNECTING) {
        wsRef.current.close()
      }
      wsRef.current = null
    }
    setStatus('disconnected')
    setDaemonState('idle')
  }, [])

  useEffect(() => {
    return () => {
      disconnect()
    }
  }, [])

  const handleToolCall = useCallback(async (call: { name: string; args: Record<string, any>; id: string }, ws: WebSocket) => {
    const newLog = {
      id: call.id,
      name: call.name,
      args: call.args,
      timestamp: Date.now(),
      status: 'pending' as const,
    }
    addLog(newLog)

    let result: any = null
    try {
      switch (call.name) {
        case 'getTime': {
          const localTime = new Date().toLocaleTimeString()
          const localDate = new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })
          result = { currentTime: localTime, currentDate: localDate, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' }
          break
        }
        case 'openWebsite': {
          const { url } = call.args
          window.open(url, '_blank')
          result = { success: true, openedUrl: url }
          break
        }
        case 'setReminder': {
          const { text, delaySeconds } = call.args
          setTimeout(() => {
            try {
              const chimeCtx = new (window.AudioContext || (window as any).webkitAudioContext)()
              const osc = chimeCtx.createOscillator()
              const gain = chimeCtx.createGain()
              osc.type = 'sine'
              osc.frequency.setValueAtTime(880, chimeCtx.currentTime)
              osc.frequency.exponentialRampToValueAtTime(1760, chimeCtx.currentTime + 0.4)
              gain.gain.setValueAtTime(0.25, chimeCtx.currentTime)
              gain.gain.exponentialRampToValueAtTime(0.001, chimeCtx.currentTime + 0.7)
              osc.connect(gain)
              gain.connect(chimeCtx.destination)
              osc.start()
              osc.stop(chimeCtx.currentTime + 0.7)
            } catch {}
          }, delaySeconds * 1000)
          result = { success: true, message: `Reminder set for ${delaySeconds}s: ${text}` }
          break
        }
        case 'searchWeb': {
          const { query } = call.args
          result = { success: true, query, summary: `Search results for "${query}": This is a simulated search response.` }
          break
        }
                case 'show_dashboard_modal': {
          const { title, content: modalContent, type } = call.args
          useUIStore.getState().openModal(title, modalContent, type || 'text')
          result = { success: true, message: 'Modal displayed to user' }
          break
        }
        case 'saveMemoryItem': {
          const { key, value } = call.args
          addMemory(key, value)
          result = { success: true, message: `Saved memory: ${key} = ${value}` }
          break
        }
        default:
          result = { success: false, error: `Unknown tool: ${call.name}` }
      }

      updateLog(call.id, { status: 'success', result })
    } catch (err: any) {
      result = { success: false, error: err.message }
      updateLog(call.id, { status: 'failed', result: err.message })
    }

    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'tool_response', response: { id: call.id, name: call.name, result } }))
    }
  }, [addLog, updateLog, addMemory])

  /** Send a typed task/question/link to the daemon; it's injected into the live
   *  session as an actionable user turn. Echoes locally for instant feedback. */
  const sendTextMessage = useCallback((content: string) => {
    const text = content.trim()
    if (!text) return
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'user_text', text }))
      useConversationStore.getState().setUserTranscript(text)
      useConversationStore.getState().setYuriTranscript('')
    }
  }, [])

  const sendCancel = useCallback(() => {
    pbQueueRef.current?.stopAll()
  }, [])

  const sendRawJSON = useCallback((data: Record<string, unknown>) => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify(data))
    }
  }, [])

  const mcpAddServer = useCallback((config: Record<string, unknown>) => {
    sendRawJSON({ type: 'mcp_add_server', config })
  }, [sendRawJSON])

  const mcpRemoveServer = useCallback((name: string) => {
    sendRawJSON({ type: 'mcp_remove_server', name })
  }, [sendRawJSON])

  const mcpRestartServer = useCallback((name: string) => {
    sendRawJSON({ type: 'mcp_restart_server', name })
  }, [sendRawJSON])

  const mcpRefreshServers = useCallback(() => {
    sendRawJSON({ type: 'mcp_get_servers' })
  }, [sendRawJSON])

  const mcpReload = useCallback(() => {
    sendRawJSON({ type: 'mcp_reload' })
  }, [sendRawJSON])

  const daemonState = useConnectionStore((s) => s.daemonState)

  return {
    sendTextMessage,
    sendCancel,
    sendRawJSON,
    connect,
    disconnect,
    connected: !!wsRef.current,
    daemonState,
    streamerRef,
    pbQueueRef,
    mcpAddServer,
    mcpRemoveServer,
    mcpRestartServer,
    mcpRefreshServers,
    mcpReload,
  }
}
