// apps/daemon/src/connectors/builtin-clients.ts
//
// Yuri's built-in OAuth clients, read from the environment (dev: the repo .env, which
// config.ts loads into process.env). They are read ONCE and then removed from the
// environment, so nothing the daemon spawns afterwards — opencode, agent CLIs, local
// connector servers — inherits the client secret. The values live on only in memory.
//
// TODO(packaging): the packaged daemon (forked by Electron main) has no .env; a release
// must pass YURI_GOOGLE_CLIENT_ID / YURI_GOOGLE_CLIENT_SECRET (and the YURI_SLACK_* and YURI_GITHUB_* pairs) from main.

import type { BuiltinClients } from './sign-in';

const NAMES = ['google', 'slack', 'github'] as const;

/** Read the built-in clients from `env` and delete their variables from it. */
export function takeBuiltinClients(env: NodeJS.ProcessEnv): BuiltinClients | undefined {
  const out: BuiltinClients = {};
  for (const name of NAMES) {
    const idVar = `YURI_${name.toUpperCase()}_CLIENT_ID`;
    const secretVar = `YURI_${name.toUpperCase()}_CLIENT_SECRET`;
    const clientId = env[idVar]?.trim();
    const clientSecret = env[secretVar]?.trim();
    delete env[idVar];
    delete env[secretVar];
    // The secret is optional: a PKCE client (Slack) has none. GitHub requires one at the token exchange.
    if (clientId) out[name] = { clientId, ...(clientSecret ? { clientSecret } : {}) };
  }
  return Object.keys(out).length ? out : undefined;
}

let cached: { value: BuiltinClients | undefined } | null = null;

/** The daemon's built-in clients: taken from process.env on first call, then from memory. */
export function builtinClients(): BuiltinClients | undefined {
  cached ??= { value: takeBuiltinClients(process.env) };
  return cached.value;
}
