// apps/daemon/src/routines/ws-contract.ts
//
// The Routines page's half of the daemon ⇄ UI contract, kept out of server.ts so it can be
// tested without a socket. Every answer goes to the ASKING window only (`reply`); state
// changes reach every window through the service's `changed` bridge (routines_state).
//
// UI → daemon:
//   create_routine  { requestId, input: RoutineInput }        → routine_op_result { requestId, ok, id?, error? }
//   update_routine  { requestId, id, patch }                  → routine_op_result { requestId, ok, id?, error? }
//   pause_routine / resume_routine / delete_routine / run_routine_now / skip_routine_today { id, requestId? }
//                                                             → routine_op_result { requestId ('' if none), ok: false, id, error } on failure only
//   preview_routine { requestId, schedule, delivery? }        → routine_preview { requestId, ok, nextRunAt?, nextRunText?, scheduleText?, deliveryText?, error? }
//   get_routine_runs { routineId }                            → routine_runs { routineId, runs: RunView[] }
//   stop_task { id }                                          → error { message } when no such task

import type { RoutineInput, RoutineService } from './service';

const ROUTINE_TYPES = new Set([
  'create_routine', 'update_routine', 'pause_routine', 'resume_routine', 'delete_routine', 'run_routine_now',
  'skip_routine_today', 'preview_routine', 'get_routine_runs', 'stop_task',
]);

const str = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
const reqId = (p: any): string => (typeof p?.requestId === 'string' ? p.requestId : '');

/** Handles one routine message. False for every other type, so handleMessage falls through. */
export function handleRoutineMessage(
  svc: RoutineService,
  payload: any,
  reply: (m: object) => void,
  stopTask: (id: string) => boolean,
): boolean {
  const type = payload?.type;
  if (typeof type !== 'string' || !ROUTINE_TYPES.has(type)) return false;

  const opFailed = (id: string, error: string) =>
    reply({ type: 'routine_op_result', requestId: reqId(payload), ok: false, id, error });

  switch (type) {
    case 'create_routine': {
      const r = svc.create(payload.input as RoutineInput);
      reply(r.ok
        ? { type: 'routine_op_result', requestId: reqId(payload), ok: true, id: r.routine.id }
        : { type: 'routine_op_result', requestId: reqId(payload), ok: false, error: r.error });
      return true;
    }
    case 'update_routine': {
      if (!str(payload.id)) {
        reply({ type: 'routine_op_result', requestId: reqId(payload), ok: false, error: 'Which routine?' });
        return true;
      }
      const patch = payload.patch && typeof payload.patch === 'object' ? payload.patch as Partial<RoutineInput> : {};
      const r = svc.update(payload.id, patch);
      reply(r.ok
        ? { type: 'routine_op_result', requestId: reqId(payload), ok: true, id: r.routine.id }
        : { type: 'routine_op_result', requestId: reqId(payload), ok: false, id: payload.id, error: r.error });
      return true;
    }
    case 'pause_routine':
    case 'resume_routine':
    case 'delete_routine':
    case 'run_routine_now':
    case 'skip_routine_today': {
      if (!str(payload.id)) return true;
      const r = type === 'pause_routine' ? svc.setEnabled(payload.id, false)
        : type === 'resume_routine' ? svc.setEnabled(payload.id, true)
          : type === 'delete_routine' ? svc.remove(payload.id)
            : type === 'skip_routine_today' ? svc.skipToday(payload.id)
              : svc.runNow(payload.id);
      // Success is visible in the routines_state broadcast; only a failure needs words.
      if (!r.ok) opFailed(payload.id, r.error);
      return true;
    }
    case 'preview_routine': {
      const delivery = typeof payload.delivery === 'string' ? payload.delivery : undefined;
      const p = svc.preview(payload.schedule, delivery);
      reply({ type: 'routine_preview', requestId: reqId(payload), ...p });
      return true;
    }
    case 'get_routine_runs': {
      if (!str(payload.routineId)) return true;
      reply({ type: 'routine_runs', routineId: payload.routineId, runs: svc.runs(payload.routineId) });
      return true;
    }
    case 'stop_task': {
      if (!str(payload.id)) return true;
      if (!stopTask(payload.id)) reply({ type: 'error', message: `No running task "${payload.id}" — it may have already finished.` });
      return true;
    }
  }
  return false;
}
