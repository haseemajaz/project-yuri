import type { RoutineViewUI, RunViewUI } from '../../stores/routines'

export function run(over: Partial<RunViewUI> = {}): RunViewUI {
  return {
    id: 'run1', routineId: 'r1', scheduledFor: 0, startedAt: null, finishedAt: null, status: 'ready',
    summary: null, detailsMd: null, error: null, late: false, deliveredVia: null, ...over,
  }
}

export function routine(over: Partial<RoutineViewUI> = {}): RoutineViewUI {
  return {
    id: 'r1', name: 'Inbox digest', instruction: '', schedule: { kind: 'once', at: 0 } as never,
    delivery: 'next_greeting', allowChanges: false, enabled: true, createdAt: 0, nextRunAt: null,
    scheduleText: '', deliveryText: '', nextRunText: null, running: false, lastRun: null, ...over,
  }
}

/** Local time today, so tests hold in any zone. */
export const at = (h: number, m = 0): number => new Date(2026, 9, 24, h, m).getTime()
