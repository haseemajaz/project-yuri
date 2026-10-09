// apps/daemon/src/conversation-mode.ts
//
// The voice side of Settings → "How she knows you're talking to her": what the
// set_conversation_mode tool accepts, and the line in her prompt that says which
// mode is on. Without that line she had no way to know, and told the user "we're
// already in live mode" when they were not.

import type { BargeInMode, EngagementConfig, GateMode } from '@yuri/shared-types';
import { isContinuousGate } from '@yuri/shared-types';

const MODES: Record<string, GateMode> = { live: 'continuous', name: 'wakeword', listening: 'classifier' };
const BARGE_IN: Record<string, BargeInMode> = { headphones: 'auto', always: 'on', never: 'off' };

/** The spoken names, for the prompt and the tool's answers. */
export const MODE_NAMES: Record<GateMode, string> = {
  continuous: 'live conversation',
  wakeword: 'name only ("Hey Yuri")',
  classifier: 'always listening (she judges each utterance)',
};
const BARGE_IN_NAMES: Record<BargeInMode, string> = {
  auto: 'only on headphones',
  on: 'always',
  off: 'never',
};

export type ModeChange = { ok: true; change: Partial<EngagementConfig> } | { ok: false; error: string };

/** The tool's arguments as an engagement-config change. */
export function parseModeChange(mode: string | undefined, bargeIn: string | undefined): ModeChange {
  const m = (mode ?? '').trim().toLowerCase();
  const b = (bargeIn ?? '').trim().toLowerCase();
  if (!m && !b) return { ok: false, error: 'Error: say which mode ("live", "name", "listening") or bargeIn ("headphones", "always", "never").' };
  const change: Partial<EngagementConfig> = {};
  if (m) {
    const gateMode = MODES[m];
    if (!gateMode) return { ok: false, error: `Error: unknown mode "${mode}". Use "live", "name" or "listening".` };
    // Every mode lives behind the gate switch — turn it on, or the choice does nothing.
    change.gateEnabled = true;
    change.gateMode = gateMode;
  }
  if (b) {
    const bi = BARGE_IN[b];
    if (!bi) return { ok: false, error: `Error: unknown bargeIn "${bargeIn}". Use "headphones", "always" or "never".` };
    change.bargeIn = bi;
  }
  return { ok: true, change };
}

/** The VOICE MODE line of her prompt. */
export function buildVoiceModeBlock(cfg: Pick<EngagementConfig, 'gateEnabled' | 'gateMode' | 'bargeIn'>): string {
  const mode = cfg.gateEnabled === false ? 'open mic (gate off — she answers everything)' : MODE_NAMES[cfg.gateMode];
  return [
    '--- VOICE MODE ---',
    `Current conversation mode: ${mode}. Interrupting you by talking: ${BARGE_IN_NAMES[cfg.bargeIn ?? 'auto']}.`,
    'To change either, use set_conversation_mode. This line is the truth — never claim a different mode is on.',
  ].join('\n');
}

/** Whether applying `next` changes the session's activity detection (needs a reconnect). */
export function needsReconnect(prev: Pick<EngagementConfig, 'gateEnabled' | 'gateMode'>, next: Pick<EngagementConfig, 'gateEnabled' | 'gateMode'>): boolean {
  return isContinuousGate(prev) !== isContinuousGate(next);
}
