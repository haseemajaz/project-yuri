// apps/e2e/harness/scripts.ts
//
// The fake brain's script shape, mirrored from apps/daemon/src/brain/fake-brain.ts (the harness does not import
// daemon source). Change both together.

export interface FakeStep {
  stage?: 'starting' | 'thinking' | 'using_tool' | 'writing' | 'retrying'
  detail?: string
  log?: string
  delay?: number
  usage?: { costUsd?: number; tokensIn?: number; tokensOut?: number }
  permission?: { kind: string; target: string; action?: string }
  hang?: true
  fail?: string
  answer?: string
}

export interface FakeScript {
  match: string
  steps: FakeStep[]
}
