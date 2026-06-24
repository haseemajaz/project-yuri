import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { PlanStore } from './plan-store';

const tmpFiles: string[] = [];
function newStore(): PlanStore {
  const p = path.join(os.tmpdir(), `yuri-plan-test-${Math.round(performance.now())}-${tmpFiles.length}.json`);
  tmpFiles.push(p);
  return new PlanStore(p);
}
afterEach(() => {
  for (const f of tmpFiles) { try { fs.unlinkSync(f); } catch {} }
  tmpFiles.length = 0;
});

describe('PlanStore', () => {
  it('creates a plan with all steps pending and one active plan', () => {
    const s = newStore();
    const plan = s.createPlan('Ship feature', ['write code', 'test', 'review']);
    expect(plan.goal).toBe('Ship feature');
    expect(plan.status).toBe('active');
    expect(plan.steps.map((x) => x.status)).toEqual(['pending', 'pending', 'pending']);
    expect(plan.steps.every((x) => typeof x.id === 'string' && x.id.length > 0)).toBe(true);
    expect(s.getActivePlan()?.id).toBe(plan.id);
  });

  it('abandons a prior active plan when a new one is created', () => {
    const s = newStore();
    const first = s.createPlan('First', ['a']);
    const second = s.createPlan('Second', ['b']);
    expect(s.getActivePlan()?.id).toBe(second.id);
    expect(first.id).not.toBe(second.id);
  });

  it('updates a step status and note', () => {
    const s = newStore();
    const plan = s.createPlan('G', ['one', 'two']);
    const stepId = plan.steps[0].id;
    const updated = s.updateStep(stepId, 'active', 'starting');
    expect(updated?.steps[0].status).toBe('active');
    expect(updated?.steps[0].note).toBe('starting');
  });

  it('auto-completes the plan when all steps are done or skipped', () => {
    const s = newStore();
    const plan = s.createPlan('G', ['one', 'two']);
    s.updateStep(plan.steps[0].id, 'done');
    const after = s.updateStep(plan.steps[1].id, 'skipped');
    expect(after?.status).toBe('completed');
    expect(s.getActivePlan()).toBeUndefined();
  });

  it('completePlan marks the active plan completed', () => {
    const s = newStore();
    s.createPlan('G', ['one', 'two']);
    const done = s.completePlan();
    expect(done?.status).toBe('completed');
    expect(s.getActivePlan()).toBeUndefined();
  });

  it('updateStep returns undefined for unknown step id', () => {
    const s = newStore();
    s.createPlan('G', ['one']);
    expect(s.updateStep('nope', 'done')).toBeUndefined();
  });

  it('updateStep returns undefined when there is no active plan', () => {
    const s = newStore();
    expect(s.updateStep('x', 'done')).toBeUndefined();
  });

  it('fires onChange with the active plan (or undefined) on mutation', () => {
    const s = newStore();
    const seen: Array<string | undefined> = [];
    s.onChange = (plan) => seen.push(plan?.status);
    s.createPlan('G', ['one']);
    s.completePlan();
    expect(seen).toEqual(['active', 'completed']);
  });
});
