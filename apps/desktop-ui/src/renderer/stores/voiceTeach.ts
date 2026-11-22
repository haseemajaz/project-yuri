import { create } from 'zustand'

/** The daemon's answer to one `voice_teach_sample` (sent to the asking window only). */
export interface TeachSampleReply {
  requestId: string
  ok: boolean
  sampleId?: string
  error?: string
  /** How it scores against the chosen person's current voiceprints (null: none yet). */
  score?: number | null
}

/** The daemon's answer to `voice_teach_finish`. */
export interface TeachFinishReply {
  requestId: string
  ok: boolean
  error?: string
  person?: { id: string; displayName: string | null }
  saved?: number
  before?: number | null
  after?: number | null
}

/** One person in Settings → Known voices (daemon `voice_profiles`). */
export interface VoiceProfile {
  id: string
  displayName: string | null
  isOwner: boolean
  lastSeen: number
  /** Voiceprints recorded in Teach Yuri a voice. */
  taught: number
  /** Voiceprints picked up from conversation. */
  learned: number
  /** Voiceprints only an older speaker model can use. */
  otherModels: number
  taughtAt: number | null
  learnedAt: number | null
  /** Mean agreement between their current voiceprints, 0–1 (null below two). */
  agreement: number | null
}

interface VoiceTeachState {
  samples: Record<string, TeachSampleReply>
  finish: Record<string, TeachFinishReply>
  /** null until the daemon has answered `get_voice_profiles`. */
  profiles: VoiceProfile[] | null
  setSample: (r: TeachSampleReply) => void
  setFinish: (r: TeachFinishReply) => void
  setProfiles: (p: VoiceProfile[]) => void
}

/** Replies by request id; the Teach panel waits on its own ids. */
export const useVoiceTeachStore = create<VoiceTeachState>((set) => ({
  samples: {},
  finish: {},
  profiles: null,
  setSample: (r) => set((s) => ({ samples: { ...s.samples, [r.requestId]: r } })),
  setFinish: (r) => set((s) => ({ finish: { ...s.finish, [r.requestId]: r } })),
  setProfiles: (profiles) => set({ profiles }),
}))
