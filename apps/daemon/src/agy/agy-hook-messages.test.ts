import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { parseAgyHookMessage, runAgyHookAction } from './agy-hook-messages';
import { hooksPath } from './approval-hook';

const tmpDirs: string[] = [];
const mkHome = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'yuri-agymsg-'));
  tmpDirs.push(d);
  return d;
};
afterEach(() => { while (tmpDirs.length) fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true }); });

describe('parseAgyHookMessage', () => {
  it('maps the three message types and ignores the rest', () => {
    expect(parseAgyHookMessage('agy_hook_get')).toBe('get');
    expect(parseAgyHookMessage('agy_hook_install')).toBe('install');
    expect(parseAgyHookMessage('agy_hook_remove')).toBe('remove');
    expect(parseAgyHookMessage('get_usage')).toBeNull();
    expect(parseAgyHookMessage(undefined)).toBeNull();
  });
});

describe('runAgyHookAction', () => {
  it('reports not_installed, installs, then removes', () => {
    const home = mkHome();
    const a = runAgyHookAction('get', home);
    expect(a.error).toBeUndefined();
    expect(a.message).toMatchObject({ type: 'agy_hook_status', status: 'not_installed', plan: { alreadyInstalled: false } });
    expect((a.message.plan as { summary: string[] }).summary.length).toBeGreaterThan(0);

    expect(runAgyHookAction('install', home).message.status).toBe('installed');
    expect(runAgyHookAction('get', home).message.plan).toMatchObject({ alreadyInstalled: true });
    expect(runAgyHookAction('remove', home).message.status).toBe('not_installed');
  });

  it('catches a refused install, returns the error and the current status', () => {
    const home = mkHome();
    fs.mkdirSync(path.dirname(hooksPath(home)), { recursive: true });
    fs.writeFileSync(hooksPath(home), '[1,2]');
    const r = runAgyHookAction('install', home);
    expect(r.error).toMatch(/not a JSON object/);
    expect(r.message).toMatchObject({ type: 'agy_hook_status', status: 'not_installed' });
  });
});
