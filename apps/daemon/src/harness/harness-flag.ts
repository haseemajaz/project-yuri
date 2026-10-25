// apps/daemon/src/harness/harness-flag.ts
//
// Pure predicate: whether Yuri's harness layer is active.
// When absent or false, behavior and prompts are byte-for-byte identical to today (R6).

import type { AiConfig } from '@yuri/shared-types';

export function isHarnessEnabled(ai?: Partial<AiConfig>): boolean {
  if (!ai || ai.harness === undefined || ai.harness === null || ai.harness === false) {
    return false;
  }
  if (ai.harness === true) {
    return true;
  }
  if (typeof ai.harness === 'object') {
    return ai.harness.enabled !== false;
  }
  return false;
}
