import { UsageStore, usageDayKey, type ModelUsage, type UsageDelta } from '@yuri/memory-engine';
import {
  DEFAULT_FREE_TIER_LIMIT,
  type ModelUsageEntry,
  type UsageSnapshot,
  type OmniRouteAccount,
} from '@yuri/shared-types';

export interface UsageMeterOptions {
  store: UsageStore;
  /** Timezone the daily quota resets in. Default America/Los_Angeles (Gemini). */
  timeZone?: string;
  /** Per-model daily request limits (model → requests/day). */
  limits?: Record<string, number>;
  /** Fallback limit for models not in `limits`. Default DEFAULT_FREE_TIER_LIMIT. */
  defaultLimit?: number;
  /** Injectable clock (tests). Default Date.now. */
  now?: () => number;
}

export interface SnapshotExtras {
  cooldownUntil?: number;
  omniroute?: { reachable: boolean; accounts: OmniRouteAccount[] };
}

/**
 * Counts every model call by (provider, model) for the current quota day and
 * surfaces it for the quota page. Backed by UsageStore (SQLite) so the running
 * daily count survives daemon restarts. `onChange` streams single-entry updates
 * to the UI; `snapshot` builds the full picture sent on connect.
 */
export class UsageMeter {
  onChange?: (entry: ModelUsageEntry) => void;

  private store: UsageStore;
  private timeZone: string;
  private limits: Record<string, number>;
  private defaultLimit: number;
  private now: () => number;
  /** Last role label seen per provider/model, for display only. */
  private roles = new Map<string, string>();

  constructor(opts: UsageMeterOptions) {
    this.store = opts.store;
    this.timeZone = opts.timeZone ?? 'America/Los_Angeles';
    this.limits = opts.limits ?? {};
    this.defaultLimit = opts.defaultLimit ?? DEFAULT_FREE_TIER_LIMIT;
    this.now = opts.now ?? Date.now;
  }

  private today(): string {
    return usageDayKey(this.now(), this.timeZone);
  }

  private limitFor(model: string): number | null {
    return this.limits[model] ?? this.defaultLimit;
  }

  private toEntry(u: ModelUsage): ModelUsageEntry {
    return {
      provider: u.provider,
      model: u.model,
      role: this.roles.get(`${u.provider}/${u.model}`),
      requests: u.requests,
      tokensIn: u.tokensIn,
      tokensOut: u.tokensOut,
      errors: u.errors,
      limit: this.limitFor(u.model),
      lastUsedAt: u.lastUsedAt,
      lastErrorAt: u.lastErrorAt,
    };
  }

  /** Record one model call. Returns the updated entry and fires onChange. */
  record(provider: string, model: string, delta: UsageDelta = {}, role?: string): ModelUsageEntry {
    if (role) this.roles.set(`${provider}/${model}`, role);
    const at = delta.at ?? this.now();
    const updated = this.store.increment(provider, model, this.today(), { ...delta, at });
    const entry = this.toEntry(updated);
    this.onChange?.(entry);
    return entry;
  }

  /** Full usage snapshot for today, folding in cooldown + OmniRoute health. */
  snapshot(extras: SnapshotExtras = {}): UsageSnapshot {
    return {
      day: this.today(),
      timeZone: this.timeZone,
      cooldownUntil: extras.cooldownUntil ?? 0,
      models: this.store.listByDay(this.today()).map((u) => this.toEntry(u)),
      omniroute: extras.omniroute,
    };
  }
}
