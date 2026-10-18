import { describe, expect, it } from 'vitest';
import { takeBuiltinClients } from './builtin-clients';

describe('takeBuiltinClients', () => {
  it('reads the google client and removes both variables from the env', () => {
    const env: NodeJS.ProcessEnv = { YURI_GOOGLE_CLIENT_ID: ' cid.apps ', YURI_GOOGLE_CLIENT_SECRET: 'SECRET', PATH: '/bin' };
    expect(takeBuiltinClients(env)).toEqual({ google: { clientId: 'cid.apps', clientSecret: 'SECRET' } });
    // Nothing spawned later (opencode, agent CLIs) can inherit the secret.
    expect(env).toEqual({ PATH: '/bin' });
  });

  it('is undefined without a client id, and still clears a stray secret', () => {
    const env: NodeJS.ProcessEnv = { YURI_GOOGLE_CLIENT_SECRET: 'SECRET' };
    expect(takeBuiltinClients(env)).toBeUndefined();
    expect(env.YURI_GOOGLE_CLIENT_SECRET).toBeUndefined();
  });

  it('keeps an id-only client (the secret is optional)', () => {
    expect(takeBuiltinClients({ YURI_GOOGLE_CLIENT_ID: 'cid.apps' })).toEqual({ google: { clientId: 'cid.apps' } });
  });

  it('also reads a Slack client (PKCE: secret optional) and removes its variables', () => {
    const env: NodeJS.ProcessEnv = {
      YURI_GOOGLE_CLIENT_ID: 'g', YURI_SLACK_CLIENT_ID: ' 123.456 ', YURI_SLACK_CLIENT_SECRET: 'SLACK-SECRET', PATH: '/bin',
    };
    expect(takeBuiltinClients(env)).toEqual({
      google: { clientId: 'g' }, slack: { clientId: '123.456', clientSecret: 'SLACK-SECRET' },
    });
    expect(env).toEqual({ PATH: '/bin' });
  });

  it('keeps a secret-less Slack client, and works without Google', () => {
    const env: NodeJS.ProcessEnv = { YURI_SLACK_CLIENT_ID: '123.456', YURI_SLACK_CLIENT_SECRET: '  ' };
    expect(takeBuiltinClients(env)).toEqual({ slack: { clientId: '123.456' } });
    expect(env.YURI_SLACK_CLIENT_SECRET).toBeUndefined();
  });

  it('drops a stray Slack secret without an id', () => {
    const env: NodeJS.ProcessEnv = { YURI_SLACK_CLIENT_SECRET: 'S' };
    expect(takeBuiltinClients(env)).toBeUndefined();
    expect(env.YURI_SLACK_CLIENT_SECRET).toBeUndefined();
  });

  it('also reads a GitHub client (its secret is required by GitHub) and removes its variables', () => {
    const env: NodeJS.ProcessEnv = { YURI_GITHUB_CLIENT_ID: ' Iv1.abc ', YURI_GITHUB_CLIENT_SECRET: 'GH-SECRET', PATH: '/bin' };
    expect(takeBuiltinClients(env)).toEqual({ github: { clientId: 'Iv1.abc', clientSecret: 'GH-SECRET' } });
    expect(env).toEqual({ PATH: '/bin' });
  });
});
