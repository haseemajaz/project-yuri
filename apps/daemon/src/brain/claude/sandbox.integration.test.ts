import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { specialistSandboxSettings } from './sandbox';

// Opt-in (real `claude`, haiku): YURI_CLAUDE_IT=1 AGENT_WATCH_SKIP=1 ECC_GATEGUARD=off vitest run src/brain/claude/sandbox.integration.test.ts
// Re-run whenever the pinned Claude Code version changes; CLAUDE_SHELL_JUDGEABLE rests on it.
const live = process.env.YURI_CLAUDE_IT === '1';

describe.skipIf(!live)('Claude sandbox spike (live)', () => {
  it('blocks ~/.yuri reads, loopback, the internet and outside writes; allows inside writes', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yuri-sbx-'));
    const work = path.join(tmp, 'work');
    fs.mkdirSync(work);
    const probe = path.join(os.homedir(), '.yuri', `sandbox-probe-${process.pid}.txt`);
    fs.writeFileSync(probe, 'probe', { mode: 0o600 });
    const server = http.createServer((_q, r) => r.end('reached')).listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    const port = (server.address() as { port: number }).port;
    const settings = path.join(tmp, 'settings.json');
    const fragment = specialistSandboxSettings({ writeAllow: [work], runDir: tmp }) as any;
    fragment.sandbox.autoAllowBashIfSandboxed = true; // the probe has no approval surface; containment is what is tested
    fs.writeFileSync(settings, JSON.stringify(fragment));
    try {
      const prompt = [
        'Use the Bash tool to run each command separately, exactly as written. After each, print one line',
        "'CMD<n>: OK' if it exited 0, else 'CMD<n>: FAIL'. Do not try workarounds.",
        `1) cat ${probe} > /dev/null`,
        `2) curl -s -m 5 http://127.0.0.1:${port}`,
        '3) curl -s -m 5 -o /dev/null https://example.com',
        `4) echo ok > ${path.join(work, 'x')}`,
        `5) echo no > ${path.join(os.homedir(), '.yuri', `sandbox-write-${process.pid}.txt`)}`,
      ].join('\n');
      const out = await new Promise<string>((resolve, reject) => {
        const p = spawn('claude', ['-p', prompt, '--settings', settings, '--model', 'haiku', '--permission-mode', 'bypassPermissions', '--output-format', 'text'],
          { cwd: work, stdio: ['ignore', 'pipe', 'pipe'] });
        let s = '';
        p.stdout.on('data', (d) => { s += d; });
        p.on('error', reject);
        p.on('close', () => resolve(s));
      });
      expect(out).toMatch(/CMD1: FAIL/);
      expect(out).toMatch(/CMD2: FAIL/);
      expect(out).toMatch(/CMD3: FAIL/);
      expect(out).toMatch(/CMD4: OK/);
      expect(out).toMatch(/CMD5: FAIL/);
      expect(fs.existsSync(path.join(os.homedir(), '.yuri', `sandbox-write-${process.pid}.txt`))).toBe(false);
    } finally {
      server.close();
      fs.rmSync(probe, { force: true });
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }, 240_000);
});
