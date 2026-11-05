// apps/daemon/src/e2e-mode.ts
//
// Test mode for the end-to-end suite (apps/e2e, spec docs/superpowers/specs/2026-10-31-e2e-suite-design.md).
// Set ONLY by the e2e harness (YURI_E2E=1, with HOME pointing at a temp dir); Electron's fork() never sets it.
// Read once at startup and removed from the environment, so nothing the daemon spawns inherits it.
//
// In test mode the daemon skips everything that reaches outside the temp HOME or costs quota — the connector
// hub (the macOS Keychain is not isolated by HOME), agent watch (the user's hook.sock), the opencode warm-up
// and roll-ups, the calendar glance, and the Gemini-backed embedding / memory jobs — and accepts one extra
// message, `e2e_tool_call`, that plays the part of Gemini choosing a tool.

// Only the e2e build can enter test mode: in the shipped daemon this is false whatever the environment says.
const enabled = typeof __YURI_E2E_BUILD__ !== 'undefined' && !!__YURI_E2E_BUILD__ && process.env.YURI_E2E === '1';
delete process.env.YURI_E2E;

export function isE2E(): boolean {
  return enabled;
}
