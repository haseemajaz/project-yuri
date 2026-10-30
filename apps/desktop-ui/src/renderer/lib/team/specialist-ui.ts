import type { AgentInfo } from '../brain-choice'
import type { SpecialistPermissionUI } from '../../stores/specialists'

/** Maps permission level to spec display phrase. */
export function levelLabel(perm: SpecialistPermissionUI): string {
  switch (perm) {
    case 'readonly':
      return 'Read-only'
    case 'ask':
      return 'Asks first'
    case 'edits':
      return 'Edits its folders'
  }
}

/**
 * Shows $ for a reported cost, or formatted tokens for agy when cost is null.
 * Never invents cost when unreported.
 */
export function costText(row: {
  costUsd: number | null
  tokensIn?: number
  tokensOut?: number
  brain?: string
}): string {
  if (row.costUsd !== null && row.costUsd !== undefined) {
    return `$${row.costUsd.toFixed(2)}`
  }
  const isAgy = row.brain === 'agy' || row.brain === 'antigravity'
  if (isAgy) {
    const total = (row.tokensIn ?? 0) + (row.tokensOut ?? 0)
    if (total >= 1000) {
      const k = total / 1000
      // If integer k, show e.g. "1k tok", else 1 decimal e.g. "16.5k tok"
      const kStr = Number.isInteger(k) ? String(k) : parseFloat(k.toFixed(1)).toString()
      return `${kStr}k tok`
    }
    return `${total} tok`
  }
  return 'not reported'
}

export interface LevelSupportOption {
  ok: boolean
  reason?: string
}

export interface LevelSupport {
  readonly: LevelSupportOption
  ask: LevelSupportOption
  edits: LevelSupportOption
}

/**
 * Checks which permission levels the chosen agent supports based on its capabilities (spec §6.3, §7.1).
 * - readonly: opencode and claude enforce it; agy does not.
 * - ask: supported by all (agy offers shell-only approvals).
 * - edits: opencode and claude have auditedEdits / grants; agy cannot audit edits.
 */
export function levelSupport(agent?: AgentInfo | null): LevelSupport {
  if (!agent) {
    return {
      readonly: { ok: true },
      ask: { ok: true },
      edits: { ok: true },
    }
  }

  const isAgy = agent.agent === 'agy'

  if (isAgy) {
    return {
      readonly: {
        ok: false,
        reason: 'Antigravity cannot enforce read-only (no tool-free / enforced read-only mode)',
      },
      ask: {
        ok: true,
        reason: 'Antigravity asks for shell commands only',
      },
      edits: {
        ok: false,
        reason: 'Antigravity has no audited edits capability',
      },
    }
  }

  return {
    readonly: { ok: true },
    ask: { ok: true },
    edits: { ok: true },
  }
}
