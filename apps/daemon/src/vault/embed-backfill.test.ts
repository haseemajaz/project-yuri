import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { openDb, VaultIndex } from '@yuri/memory-engine';
import { resolveVaultRoots } from './vault-roots';
import { VaultService } from './vault-service';
import { runEmbedBackfill, shouldNotifyPaused } from './embed-backfill';

function setup(embedOk: (n: number) => boolean) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bf-'));
  for (let i = 0; i < 5; i++) fs.writeFileSync(path.join(dir, `n${i}.md`), `# N${i}\nbody ${i}`);
  const index = new VaultIndex(openDb(':memory:'));
  let calls = 0;
  const vault = new VaultService({ index, roots: () => resolveVaultRoots({ kind: 'obsidian', vaultPath: dir, subfolder: 'Yuri' }), embed: async () => (embedOk(++calls) ? new Float32Array([1]) : null) });
  vault.rescan();
  return { vault, index };
}

describe('runEmbedBackfill', () => {
  it('embeds user notes up to the remaining daily cap', async () => {
    const { vault, index } = setup(() => true);
    expect(await runEmbedBackfill({ vault, index, cap: 3, day: 'd1' })).toEqual({ embedded: 3, exhausted: true });
    expect(await runEmbedBackfill({ vault, index, cap: 3, day: 'd1' })).toEqual({ embedded: 0, exhausted: true });
    expect(await runEmbedBackfill({ vault, index, cap: 3, day: 'd2' })).toEqual({ embedded: 2, exhausted: false });
  });
  it('stops for the day on the first failed embed', async () => {
    const { vault, index } = setup((n) => n < 2);
    expect(await runEmbedBackfill({ vault, index, cap: 100, day: 'd1' })).toEqual({ embedded: 1, exhausted: true });
  });
});

describe('shouldNotifyPaused', () => {
  it('notifies only when exhausted with user notes still pending', () => {
    expect(shouldNotifyPaused({ embedded: 3, exhausted: true }, true)).toBe(true);
    expect(shouldNotifyPaused({ embedded: 0, exhausted: true }, true)).toBe(true);
    expect(shouldNotifyPaused({ embedded: 3, exhausted: true }, false)).toBe(false);
    expect(shouldNotifyPaused({ embedded: 2, exhausted: false }, true)).toBe(false);
  });
});
