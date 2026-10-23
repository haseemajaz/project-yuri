/**
 * The `yuri` opencode v2 server plugin, loaded only by Yuri's own opencode server
 * (OPENCODE_CONFIG_CONTENT `plugins: [{package, options: {endpoint, token}}]`).
 *
 * Types only from @opencode/plugin: `Plugin.define` is an identity function, so the bundle
 * exports the plain object and carries no runtime dependency on it.
 */
import type { Context, Plugin } from '@opencode/plugin/promise/plugin';
import type { Registration } from '@opencode/plugin/promise/registration';
import { daemonClient } from './client.js';
import { onContext, onEvaluate, onExecuteBefore } from './hooks.js';
import { addTools } from './tools.js';

async function setup(ctx: Context) {
  const opts = (ctx.options ?? {}) as Record<string, unknown>;
  const endpoint = typeof opts.endpoint === 'string' ? opts.endpoint : '';
  const token = typeof opts.token === 'string' ? opts.token : '';
  if (!endpoint || !token) {
    console.warn('[yuri plugin] missing endpoint or token in plugin options; not loading');
    return;
  }
  const client = daemonClient({ endpoint, token });

  // Every handler swallows its own errors: a throwing hook would fail the user's turn.
  const regs: Registration[] = await Promise.all([
    ctx.tool.transform((editor) => addTools(editor, client)),
    ctx.session.hook('context', (e) => onContext(client, e).catch(() => {})),
    ctx.permission.hook('evaluate', (e) => onEvaluate(client, e).catch(() => {})),
    ctx.tool.hook('execute.before', (e) => {
      try {
        onExecuteBefore(e);
      } catch {
        /* never block a tool call over the stamp */
      }
    }),
  ]);

  return async () => {
    await Promise.allSettled(regs.map((r) => r.dispose()));
  };
}

const plugin: Plugin = { id: 'yuri', setup };
export default plugin;
