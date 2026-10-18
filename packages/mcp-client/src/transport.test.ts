import { describe, expect, it } from 'vitest';
import { stdioEnv, stdioSpawnOptions } from './transport';

describe('stdioEnv', () => {
  const base = { HOME: '/Users/u', OPENCODE_SERVER_PASSWORD: 'pw', GEMINI_API_KEY: 'key' };

  it('inherits the daemon environment by default (back-compat)', () => {
    expect(stdioEnv({ env: { A: '1' } }, base)).toEqual({ ...base, A: '1' });
    expect(stdioEnv({}, base)).toEqual(base);
  });

  it('with inheritEnv false, passes only the config env', () => {
    const env = stdioEnv({ env: { A: '1', HOME: '/h' }, inheritEnv: false }, base);
    expect(env).toEqual({ A: '1', HOME: '/h' });
    expect(env).not.toHaveProperty('OPENCODE_SERVER_PASSWORD');
    expect(stdioEnv({ inheritEnv: false }, base)).toEqual({});
  });
});

describe('stdioSpawnOptions', () => {
  it('passes cwd through when set, and leaves it out otherwise', () => {
    expect(stdioSpawnOptions({ inheritEnv: false, cwd: '/state/x' }).cwd).toBe('/state/x');
    expect('cwd' in stdioSpawnOptions({ inheritEnv: false })).toBe(false);
  });
});
