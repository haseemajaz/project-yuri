import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { isE2E } from './e2e-mode';

describe('e2e test mode', () => {
  it('is off unless the harness set YURI_E2E', () => {
    expect(isE2E()).toBe(false);
  });

  // The shipped daemon (dist/, what the DMG copies) is built with __YURI_E2E_BUILD__=false, so the fake brain and
  // the test door are compiled out. Checked when a build is present (CI builds before testing).
  it('leaves no e2e code in the shipped bundle', () => {
    const bundle = path.resolve(__dirname, '../dist/index.cjs');
    if (!fs.existsSync(bundle)) return;
    const code = fs.readFileSync(bundle, 'utf8');
    for (const marker of ['fperm_', 'fses_', 'e2e_tool_result', 'YURI_E2E_SCRIPTS', 'OK (no script)']) {
      expect(code, marker).not.toContain(marker);
    }
  });

  // The test-only door (`e2e_tool_call`) must never open in the shipped app: Electron's main process forks the
  // daemon, so it must never set the flag.
  it('is never set by the Electron main process', () => {
    const main = fs.readFileSync(path.resolve(__dirname, '../../desktop-ui/src/main/index.ts'), 'utf8');
    expect(main).not.toContain('YURI_E2E');
  });
});
