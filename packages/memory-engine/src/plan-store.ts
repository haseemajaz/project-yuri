import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

export type PlanStepStatus = 'pending' | 'active' | 'done' | 'skipped' | 'failed';
export type PlanStatus = 'active' | 'completed' | 'abandoned';

export interface PlanStep {
  id: string;
  description: string;
  status: PlanStepStatus;
  note?: string;
}

export interface Plan {
  id: string;
  goal: string;
  steps: PlanStep[];
  status: PlanStatus;
  createdAt: string;
  updatedAt: string;
}

export class PlanStore {
  private dbPath: string;
  private plans: Plan[] = [];
  public onChange?: (plan: Plan | undefined) => void;

  constructor(dbPath?: string) {
    if (dbPath) {
      this.dbPath = dbPath;
    } else {
      const dir = path.join(os.homedir(), '.yuri');
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      this.dbPath = path.join(dir, 'plans.json');
    }
    this.load();
  }

  private load(): void {
    try {
      if (fs.existsSync(this.dbPath)) {
        this.plans = JSON.parse(fs.readFileSync(this.dbPath, 'utf8'));
      }
    } catch (e) {
      console.error('Failed to load plans:', e);
      this.plans = [];
    }
  }

  private save(changed?: Plan): void {
    try {
      fs.writeFileSync(this.dbPath, JSON.stringify(this.plans, null, 2), 'utf8');
    } catch (e) {
      console.error('Failed to save plans:', e);
    }
    if (this.onChange) {
      this.onChange(changed ?? this.getActivePlan());
    }
  }

  getActivePlan(): Plan | undefined {
    return this.plans.find((p) => p.status === 'active');
  }

  createPlan(goal: string, steps: string[]): Plan {
    const existing = this.getActivePlan();
    if (existing) {
      existing.status = 'abandoned';
      existing.updatedAt = new Date().toISOString();
    }
    const now = new Date().toISOString();
    const plan: Plan = {
      id: `plan_${crypto.randomUUID().split('-')[0]}`,
      goal,
      steps: steps.map((description) => ({
        id: `step_${crypto.randomUUID().split('-')[0]}`,
        description,
        status: 'pending' as PlanStepStatus,
      })),
      status: 'active',
      createdAt: now,
      updatedAt: now,
    };
    this.plans.push(plan);
    this.save(plan);
    return plan;
  }

  updateStep(stepId: string, status: PlanStepStatus, note?: string): Plan | undefined {
    const plan = this.getActivePlan();
    if (!plan) return undefined;
    const step = plan.steps.find((s) => s.id === stepId);
    if (!step) return undefined;
    step.status = status;
    if (note !== undefined) step.note = note;
    plan.updatedAt = new Date().toISOString();
    if (plan.steps.every((s) => s.status === 'done' || s.status === 'skipped')) {
      plan.status = 'completed';
    }
    this.save(plan);
    return plan;
  }

  completePlan(): Plan | undefined {
    const plan = this.getActivePlan();
    if (!plan) return undefined;
    plan.status = 'completed';
    plan.updatedAt = new Date().toISOString();
    this.save(plan);
    return plan;
  }
}

export const planStore = new PlanStore();
