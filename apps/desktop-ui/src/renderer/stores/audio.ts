import { create } from 'zustand'

interface AudioState {
  isMicActive: boolean
  isPlaying: boolean
  /** The user has muted the microphone: captured audio is dropped before it
   *  reaches the daemon, so nothing they say gets to Yuri. Not persisted — a
   *  restart should never leave her deaf with no visible reason. */
  micMuted: boolean
  volume: number
  analyserData: number[]
  micFilterEcho: boolean
  micFilterNoise: boolean
  micFilterGain: boolean
  selectedVoice: string
  wakeWordEnabled: boolean
  wakeWordStatus: 'idle' | 'loading' | 'listening' | 'error'
  wakeWordError: string | null
  setMicActive: (active: boolean) => void
  setPlaying: (playing: boolean) => void
  setMicMuted: (muted: boolean) => void
  setVolume: (volume: number) => void
  setAnalyserData: (data: number[]) => void
  setMicFilterEcho: (enabled: boolean) => void
  setMicFilterNoise: (enabled: boolean) => void
  setMicFilterGain: (enabled: boolean) => void
  setSelectedVoice: (voice: string) => void
  setWakeWordEnabled: (enabled: boolean) => void
  setWakeWordStatus: (status: 'idle' | 'loading' | 'listening' | 'error') => void
  setWakeWordError: (error: string | null) => void
}

export const useAudioStore = create<AudioState>((set) => ({
  isMicActive: false,
  isPlaying: false,
  micMuted: false,
  volume: 0,
  analyserData: [],
  micFilterEcho: true,
  micFilterNoise: true,
  micFilterGain: true,
  selectedVoice: (() => {
    try { return localStorage.getItem('yuri_voice') || 'Kore' } catch { return 'Kore' }
  })(),
  wakeWordEnabled: (() => {
    try { return localStorage.getItem('yuri_wakeword') === 'true' } catch { return false }
  })(),
  wakeWordStatus: 'idle',
  wakeWordError: null,

  setMicActive: (isMicActive) => set({ isMicActive }),
  setPlaying: (isPlaying) => set({ isPlaying }),
  setMicMuted: (micMuted) => set({ micMuted }),
  setVolume: (volume) => set({ volume }),
  setAnalyserData: (analyserData) => set({ analyserData }),
  setMicFilterEcho: (micFilterEcho) => set({ micFilterEcho }),
  setMicFilterNoise: (micFilterNoise) => set({ micFilterNoise }),
  setMicFilterGain: (micFilterGain) => set({ micFilterGain }),
  setSelectedVoice: (selectedVoice) => {
    try { localStorage.setItem('yuri_voice', selectedVoice) } catch {}
    set({ selectedVoice })
  },
  setWakeWordEnabled: (wakeWordEnabled) => {
    try { localStorage.setItem('yuri_wakeword', String(wakeWordEnabled)) } catch {}
    set({ wakeWordEnabled })
  },
  setWakeWordStatus: (wakeWordStatus) => set({ wakeWordStatus }),
  setWakeWordError: (wakeWordError) => set({ wakeWordError }),
}))
