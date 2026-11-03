import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from './config';

describe('loadConfig', () => {
  let home: string;
  let prevHome: string | undefined;

  beforeEach(() => {
    prevHome = process.env.HOME;
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'yuri-config-test-'));
    process.env.HOME = home; // os.homedir() reads HOME, so the real ~/.yuri is never touched
  });

  afterEach(() => {
    process.env.HOME = prevHome;
    fs.rmSync(home, { recursive: true, force: true });
  });

  it('keeps connector connections across a restart', () => {
    // Dropping these made every connector read as disconnected after a restart, and
    // the next save then erased them from disk.
    fs.mkdirSync(path.join(home, '.yuri'), { recursive: true });
    fs.writeFileSync(path.join(home, '.yuri', 'config.json'), JSON.stringify({
      envImportedAt: 1,
      connections: { gmail: { connectorId: 'gmail', account: 'google', connectedAt: 1792300000000 } },
      connectorRedirectPort: 47900,
    }));
    const config = loadConfig();
    expect(config.connections).toEqual({ gmail: { connectorId: 'gmail', account: 'google', connectedAt: 1792300000000 } });
    expect(config.connectorRedirectPort).toBe(47900);
  });

  it('defaults the connector agent port to 4198 and keeps a configured one', () => {
    expect(loadConfig().connectorAgentPort).toBe(4198);
    fs.mkdirSync(path.join(home, '.yuri'), { recursive: true });
    fs.writeFileSync(path.join(home, '.yuri', 'config.json'), JSON.stringify({ envImportedAt: 1, connectorAgentPort: 4300 }));
    expect(loadConfig().connectorAgentPort).toBe(4300);
  });

  it('keeps the MCP migration flag and remaining servers across a restart', () => {
    fs.mkdirSync(path.join(home, '.yuri'), { recursive: true });
    fs.writeFileSync(path.join(home, '.yuri', 'config.json'), JSON.stringify({
      envImportedAt: 1,
      mcpServers: [],
      mcpServersMigratedAt: 1792300000000,
      mcpServersSkipped: ['Insecure'],
    }));
    const config = loadConfig();
    expect(config.mcpServersMigratedAt).toBe(1792300000000);
    expect(config.mcpServers).toEqual([]);
    expect(config.mcpServersSkipped).toEqual(['Insecure']);
  });

  it('has no daily budget by default and keeps a saved one', () => {
    expect(loadConfig().spend).toEqual({});
    fs.mkdirSync(path.join(home, '.yuri'), { recursive: true });
    fs.writeFileSync(path.join(home, '.yuri', 'config.json'), JSON.stringify({ envImportedAt: 1, spend: { dailyBudgetUsd: 3 } }));
    expect(loadConfig().spend?.dailyBudgetUsd).toBe(3);
  });

  it('resolves the awareness section: defaults when absent (screen off), saved fields kept', () => {
    expect(loadConfig().awareness?.screen.enabled).toBe(false);
    fs.mkdirSync(path.join(home, '.yuri'), { recursive: true });
    fs.writeFileSync(path.join(home, '.yuri', 'config.json'), JSON.stringify({ envImportedAt: 1, awareness: { mutedApps: ['Messages'], screen: { enabled: true } } }));
    const a = loadConfig().awareness!;
    expect(a.mutedApps).toEqual(['Messages']);
    expect(a.screen).toEqual({ enabled: true, minGapMin: 30, dailyCap: 8 });
  });
});
