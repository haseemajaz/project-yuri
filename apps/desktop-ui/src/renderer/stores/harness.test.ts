import { describe, expect, it } from 'vitest'
import { useHarnessStore, type HarnessStateUI } from './harness'

describe('harness store', () => {
  it('updates state and retains snapshot', () => {
    const mockState: HarnessStateUI = {
      enabled: true,
      version: 'v1',
      versions: ['v1'],
      bundle: {
        agentsMd: '# Rules',
        tipsMd: '# Tips',
        changelogMd: '# Changelog',
        skills: [
          {
            name: 'repo-checks',
            version: '1.0.0',
            description: 'Check repo',
            taskClasses: ['code'],
            keywords: ['test'],
            content: '# Repo Checks',
          },
        ],
      },
      learner: {
        callsToday: 1,
        proposalsToday: 0,
        streak: 0,
        running: false,
      },
      evals: [],
      runs: [
        {
          runId: 'r1',
          kind: 'think',
          taskSummary: 'test task',
          status: 'completed',
          outcome: 'verified_success',
          createdAt: 1000,
          costUsd: null,
          costState: 'unavailable',
          attempts: [],
        },
      ],
    }

    useHarnessStore.getState().setState(mockState)
    const stored = useHarnessStore.getState().state

    expect(stored?.version).toBe('v1')
    expect(stored?.bundle.skills[0].name).toBe('repo-checks')
    expect(stored?.runs).toHaveLength(1)
    expect(stored?.runs[0].outcome).toBe('verified_success')
  })
})
