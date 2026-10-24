import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// opencode 2.1.2 loads a configured local plugin only from a DIRECTORY ("configured plugin path
// must be a directory"), and in it only `server.js` or `index.js` (it resolves <dir>/server, then
// <dir>/index; package.json `exports` is not read). Both verified live in Task 16. So what matters
// about dist/ is: the bundle is dist/index.js (and nothing is emitted as server.js, which would win),
// and the package.json beside it makes that file ESM. The rest of the manifest is free to change.
describe('dist package manifest', () => {
  const manifest = JSON.parse(readFileSync(new URL('../dist-package.json', import.meta.url), 'utf8'));
  const build: string = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).scripts.build;

  it('makes the bundle an ES module', () => {
    expect(manifest.type).toBe('module');
  });

  it('does not point Node at any entry other than index.js', () => {
    // Not read by opencode, but anything else resolving the directory must land on the same file.
    const entries = [manifest.main, typeof manifest.exports === 'string' ? manifest.exports : manifest.exports?.['.']]
      .filter((e) => e !== undefined);
    for (const e of entries) expect(e).toMatch(/^(\.\/)?index\.js$/);
  });

  it('needs nothing installed beside it', () => {
    // dist/ is loaded as-is (and staged as-is into the packaged app): the bundle must be self-contained.
    expect(manifest.dependencies ?? {}).toEqual({});
  });

  it('is copied next to a bundle the build writes as dist/index.js', () => {
    expect(build).toMatch(/--outfile=dist\/index\.js(\s|$)/);
    expect(build).not.toMatch(/dist\/server\.js/);
    expect(build).toMatch(/cp dist-package\.json dist\/package\.json/);
  });
});
