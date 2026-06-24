import { create } from 'zustand'

export type PlanStepStatus = 'pending' | 'active' | 'done' | 'skipped' | 'failed'

export interface PlanStep {
  id: string
  description: string
  status: PlanStepStatus
  note?: string
}

export interface Plan {
  id: string
  goal: string
  steps: PlanStep[]
  status: 'active' | 'completed' | 'abandoned'
  createdAt: string
  updatedAt: string
}

interface PlanState {
  activePlan: Plan | null
  setActivePlan: (plan: Plan | null) => void
}

export const usePlanStore = create<PlanState>((set) => ({
  activePlan: null,
  setActivePlan: (plan) => set({ activePlan: plan }),
}))
