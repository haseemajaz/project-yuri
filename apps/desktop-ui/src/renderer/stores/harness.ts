import { create } from 'zustand'

export interface HarnessRunAttemptUI {
  attemptId: string
  agent: string
  model?: string
  effort?: string
  status: string
  startedAt: number
  endedAt?: number
  costUsd?: number
  fallbackReason?: string
}

export interface HarnessRunUI {
  runId: string
  kind: string
  taskSummary: string
  taskClass?: string
  status: string
  outcome: string
  outcomeSource?: string
  skills?: string
  policyReason?: string
  createdAt: number
  endedAt?: number
  durationMs?: number
  costUsd: number | null
  costState: 'reported' | 'partial' | 'unavailable'
  attempts: HarnessRunAttemptUI[]
}

export interface HarnessSkillUI {
  name: string
  version: string
  description: string
  taskClasses: string[]
  keywords: string[]
  content: string
}

export interface HarnessStateUI {
  enabled: boolean
  version: string
  versions: string[]
  bundle: {
    agentsMd: string
    tipsMd: string
    changelogMd: string
    skills: HarnessSkillUI[]
  }
  learner: {
    callsToday: number
    proposalsToday: number
    streak: number
    running: boolean
  }
  evals: Array<{
    id: string
    task: string
    taskClass: string
    expectedSkills?: string[]
    forbiddenSkills?: string[]
    description?: string
  }>
  runs: HarnessRunUI[]
}

interface HarnessStoreState {
  state: HarnessStateUI | null
  setState: (s: HarnessStateUI) => void
}

export const useHarnessStore = create<HarnessStoreState>((set) => ({
  state: null,
  setState: (state) => set({ state }),
}))
