import { OpenCode, type OpenCodeClient } from '@opencode/client';

export type { OpenCodeClient } from '@opencode/client';

// Yuri's private opencode server always runs with a password, and opencode
// checks HTTP Basic with the fixed username `opencode`.
export function basicAuth(password: string): string {
  return 'Basic ' + Buffer.from('opencode:' + password).toString('base64');
}

// `fetchImpl` exists for tests; production uses the global fetch.
export function makeBrainClient(url: string, password: string, fetchImpl?: typeof fetch): OpenCodeClient {
  return OpenCode.make({
    baseUrl: url,
    headers: { authorization: basicAuth(password) },
    ...(fetchImpl ? { fetch: fetchImpl } : {}),
  });
}
