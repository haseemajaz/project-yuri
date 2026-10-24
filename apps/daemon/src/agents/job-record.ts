// apps/daemon/src/agents/job-record.ts
//
// What a dispatched background job leaves behind the moment it starts: a `job` memory (so the
// Memory view lists it) and a running Activity row keyed by the job id (finishJob updates it).
// Shared by the voice `dispatch_subagent` and the plugin's `yuri_delegate`, so both look the same.

import { persistentMemory } from '@yuri/memory-engine';
import { activityLog, type ActivityEvent } from '../activity-log';
import type { Job } from '../job-manager';

export interface JobRecordDeps {
  addMemory(key: string, content: string, type: 'job', status: 'active'): unknown;
  record(e: Omit<ActivityEvent, 'id' | 'ts'>): unknown;
}

const defaults: JobRecordDeps = {
  addMemory: (key, content, type, status) => persistentMemory.addMemory(key, content, type, status),
  record: (e) => activityLog.record(e),
};

/** `facts` adds caller-specific debug facts (where the folder came from, who delegated it). */
export function recordDispatchedJob(job: Job, task: string, facts: Record<string, string>, deps: JobRecordDeps = defaults): void {
  // The memory is a courtesy for the Memory view; a failed write must not hide the running job.
  try {
    deps.addMemory(`${job.agent.toUpperCase()} JOB [${job.id}]`, `Task: ${task}`, 'job', 'active');
  } catch (e) { console.error('[YURI:jobs] job memory not saved:', e); }
  deps.record({
    kind: 'job', title: `job · ${job.agent}${job.continuedFrom ? ' (continued)' : ''}`, status: 'running',
    refId: job.id, detail: task.slice(0, 120),
    // The log path from the start, so a job that hangs can be inspected while it is still running.
    debug: {
      logFile: job.logFile,
      facts: {
        job: job.id, agent: job.agent, model: job.model ?? '', cwd: job.cwd ?? '', ...facts,
        continues: job.continuedFrom ?? '', session: job.sessionId ?? '', task, brief: job.brief ? 'yes' : '',
      },
    },
  });
}
