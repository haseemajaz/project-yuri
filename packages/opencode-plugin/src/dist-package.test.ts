import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// opencode 2.1.2 loads a configured local plugin only from a DIRECTORY ("configured plugin path
// must be a directory"), and in it only `server.js` or `index.js` (it resolves <dir>/server, then
// <dir>/index; package.json `exports` is not read). Both verified live in Task 16. So the bundle is
// dist/index.js, and this manifest beside it keeps it an ESM package.
describe('dist package manifest', () => {
  const manifest = JSON.parse(readFileSync(new URL('../dist-package.json', import.meta.url), 'utf8'));
  const build: string = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).scripts.build;

  it('is an ESM package whose entry is the bundle', () => {
    expect(manifest.type).toBe('module');
    expect(manifest.exports).toEqual({ '.': './index.js' });
    expect(manifest.dependencies).toBeUndefined();
  });

  it('is copied next to the bundle by the build', () => {
    expect(build).toContain('--outfile=dist/index.js');
    expect(build).toContain('cp dist-package.json dist/package.json');
  });
});
