// apps/daemon/src/settings.ts
//
// The values that used to live in .env, now owned by ~/.yuri/config.json and the
// Settings page. Pure, so the import rules and validation are tested directly.
//
// .env is read ONCE: the first start without `envImportedAt` copies over any value
// config.json does not have yet, stamps the file, and from then on .env is ignored.
// It used to OVERRIDE config.json on every start, which would have silently undone
// any change made in the UI to a value .env also set.

import { parseBrainSetting } from './brain/brain-choice';
import { applyAgentsUpdate } from './agents/agent-policy';
import { DEFAULT_AWARENESS_CONFIG, DEFAULT_SYSTEM_PROMPT, GEMINI_LIVE_VOICES, type HarnessConfig, type SettingsDto, type YuriConfig, type AgentsConfig } from '@yuri/shared-types';

type Env = Record<string, string | undefined>;

const PORT_MIN = 1024;
const PORT_MAX = 65535;

function toPort(v: unknown): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
  return Number.isInteger(n) && n >= PORT_MIN && n <= PORT_MAX ? n : null;
}

/**
 * Copy .env values into the raw config file contents, once. Returns the new raw
 * object and the names imported; `changed` is true whenever the file needs
 * writing (the stamp alone counts, so the import never runs twice).
 */
export function importEnvOnce(raw: Record<string, any>, env: Env, now = Date.now()): { raw: Record<string, any>; imported: string[]; changed: boolean } {
  if (raw.envImportedAt) return { raw, imported: [], changed: false };
  const out = structuredClone(raw);
  const imported: string[] = [];
  const set = (name: string, has: boolean, apply: () => boolean | void) => {
    const v = env[name];
    if (v === undefined || v.trim() === '' || has) return;
    if (apply() !== false) imported.push(name);
  };
  out.server ??= {};
  out.voice ??= {};
  set('YURI_PORT', out.server.port !== undefined, () => {
    const p = toPort(env.YURI_PORT);
    if (!p) return false;
    out.server.port = p;
  });
  set('YURI_HOST', out.server.host !== undefined, () => { out.server.host = env.YURI_HOST!.trim(); });
  set('YURI_SYSTEM_PROMPT', out.voice.systemPrompt !== undefined, () => { out.voice.systemPrompt = env.YURI_SYSTEM_PROMPT; });
  set('YURI_LANGUAGE', out.voice.language !== undefined, () => { out.voice.language = env.YURI_LANGUAGE!.trim(); });
  set('YURI_PUSH_TO_TALK_KEY', out.voice.pushToTalkKey !== undefined, () => { out.voice.pushToTalkKey = env.YURI_PUSH_TO_TALK_KEY; });
  set('YURI_PROJECT_DIRS', Array.isArray(out.projectDirs) && out.projectDirs.length > 0, () => {
    out.projectDirs = env.YURI_PROJECT_DIRS!.split(',').map((s) => s.trim()).filter(Boolean);
  });
  // The thinker pin is one unit: import provider and model together, or neither.
  const hasThinker = !!(out.ai?.thinker?.providerID || out.ai?.thinker?.modelID);
  set('YURI_THINK_PROVIDER', hasThinker, () => { out.ai ??= {}; out.ai.thinker = { ...out.ai.thinker, providerID: env.YURI_THINK_PROVIDER!.trim() }; });
  set('YURI_THINK_MODEL', hasThinker, () => { out.ai ??= {}; out.ai.thinker = { ...out.ai.thinker, modelID: env.YURI_THINK_MODEL!.trim() }; });
  set('YURI_OPENCODE_PORT', out.opencode?.port !== undefined, () => {
    const p = toPort(env.YURI_OPENCODE_PORT);
    if (!p) return false;
    out.opencode = { ...out.opencode, port: p };
  });
  if (Object.keys(out.server).length === 0) delete out.server;
  if (Object.keys(out.voice).length === 0) delete out.voice;
  out.envImportedAt = now;
  return { raw: out, imported, changed: true };
}

/** What the Settings page shows. */
export function settingsDto(c: YuriConfig): SettingsDto {
  return {
    server: { port: c.server.port, host: c.server.host },
    voice: {
      language: c.voice.language || 'en-IN',
      voiceName: c.voice.voiceName || 'Kore',
      systemPrompt: c.voice.systemPrompt || DEFAULT_SYSTEM_PROMPT,
    },
    thinker: { providerID: c.ai.thinker?.providerID, modelID: c.ai.thinker?.modelID },
    ...(c.ai.brain ? { brain: c.ai.brain } : {}),
    ...(c.ai.harness !== undefined ? { harness: c.ai.harness } : {}),
    opencode: { port: c.opencode?.port },
    awareness: { enabled: (c.awareness ?? DEFAULT_AWARENESS_CONFIG).enabled, urls: (c.awareness ?? DEFAULT_AWARENESS_CONFIG).urls },
  };
}

export interface SettingsUpdate {
  server?: Partial<SettingsDto['server']>;
  voice?: Partial<SettingsDto['voice']>;
  thinker?: { providerID?: string; modelID?: string };
  /** `null` clears `ai.brain` (back to opencode alone). */
  brain?: unknown;
  /** `ai.harness` setting: boolean or config object; `null` or `false` disables. */
  harness?: unknown;
  /** `port: null` (or '') clears it back to "pick a free port". */
  opencode?: { port?: number | string | null };
  /** Settings → Awareness switches. */
  awareness?: { enabled?: boolean; urls?: boolean };
  /** Settings → Background agents: per-agent enabled/model. Missing agents keep current. */
  agents?: AgentsConfig;
}

export interface SettingsApplied {
  errors: string[];
  /** Her voice session must reconnect (language, voice and prompt are fixed at connect). */
  reconnectVoice: boolean;
  /** The thinker's model pin changed. */
  thinker: boolean;
  /** `ai.brain` changed. */
  brain: boolean;
  /** Takes effect only after Yuri restarts (ports, host). */
  restart: string[];
  /** An awareness switch changed (the watchers restart with it). */
  awareness: boolean;
}

// '~' leads opencode's OpenRouter "latest" aliases (~anthropic/claude-sonnet-latest);
// a leading '-' stays out — passed to a CLI it would read as a flag.
const ID_RE = /^[A-Za-z0-9~][A-Za-z0-9._:/@~\-\[\]]{0,99}$/;
const LANG_RE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;
const HOST_RE = /^[A-Za-z0-9.\-:\[\]]{1,253}$/;

export function parseHarnessSetting(v: unknown): { ok: true; harness: boolean | HarnessConfig | null } | { ok: false; error: string } {
  if (v === null || v === false) return { ok: true, harness: null };
  if (v === true) return { ok: true, harness: true };
  if (!v || typeof v !== 'object' || Array.isArray(v)) return { ok: false, error: 'harness must be true, false, null, or a configuration object.' };
  const value = v as Record<string, unknown>;
  for (const key of Object.keys(value)) {
    if (key !== 'enabled' && key !== 'budget') return { ok: false, error: `Unknown harness field "${key}".` };
  }
  const result: HarnessConfig = {};
  if (value.enabled !== undefined) {
    if (typeof value.enabled !== 'boolean') return { ok: false, error: 'harness.enabled must be a boolean.' };
    result.enabled = value.enabled;
  }
  if (value.budget !== undefined) {
    if (!value.budget || typeof value.budget !== 'object' || Array.isArray(value.budget)) return { ok: false, error: 'harness.budget must be an object.' };
    const budget = value.budget as Record<string, unknown>;
    const parsed: NonNullable<HarnessConfig['budget']> = {};
    for (const key of Object.keys(budget)) {
      if (!['maxCostUsd', 'thinkMaxCostUsd', 'jobMaxCostUsd', 'timeoutMs'].includes(key)) return { ok: false, error: `Unknown harness.budget field "${key}".` };
      const n = budget[key];
      if (key === 'timeoutMs') {
        if (typeof n !== 'number' || !Number.isInteger(n) || n < 10_000 || n > 3_600_000) return { ok: false, error: 'harness.budget.timeoutMs must be an integer from 10000 to 3600000.' };
      } else if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0 || n > 1000) {
        return { ok: false, error: `harness.budget.${key} must be a finite number greater than 0 and at most 1000.` };
      }
      (parsed as Record<string, unknown>)[key] = n;
    }
    result.budget = parsed;
  }
  return { ok: true, harness: result };
}

/**
 * Apply a Settings-page change to `c` in place. Invalid fields are left as they
 * were and reported; valid ones are applied, so one bad field does not lose the rest.
 */
export function applySettings(c: YuriConfig, u: SettingsUpdate): SettingsApplied {
  const res: SettingsApplied = { errors: [], reconnectVoice: false, thinker: false, brain: false, restart: [], awareness: false };

  if (u.server?.port !== undefined && u.server.port !== c.server.port) {
    const p = toPort(u.server.port);
    if (p === null) res.errors.push(`Daemon port must be a whole number from ${PORT_MIN} to ${PORT_MAX}.`);
    else { c.server.port = p; res.restart.push('daemon port'); }
  }
  if (u.server?.host !== undefined && u.server.host.trim() !== c.server.host) {
    const h = u.server.host.trim();
    if (!HOST_RE.test(h)) res.errors.push(`"${h}" is not a valid host.`);
    else { c.server.host = h; res.restart.push('daemon host'); }
  }

  if (u.voice?.language !== undefined && u.voice.language.trim() !== c.voice.language) {
    const l = u.voice.language.trim();
    if (!LANG_RE.test(l)) res.errors.push(`"${l}" is not a language code like en-IN or gu-IN.`);
    else { c.voice.language = l; res.reconnectVoice = true; }
  }
  if (u.voice?.voiceName !== undefined && u.voice.voiceName !== c.voice.voiceName) {
    if (!(GEMINI_LIVE_VOICES as readonly string[]).includes(u.voice.voiceName)) res.errors.push(`Unknown voice "${u.voice.voiceName}".`);
    else { c.voice.voiceName = u.voice.voiceName; res.reconnectVoice = true; }
  }
  if (u.voice?.systemPrompt !== undefined) {
    // Empty means "back to the default", not "no personality at all".
    const p = u.voice.systemPrompt.trim() ? u.voice.systemPrompt : DEFAULT_SYSTEM_PROMPT;
    if (p.length > 20_000) res.errors.push('The personality prompt is too long (20,000 characters at most).');
    else if (p !== c.voice.systemPrompt) { c.voice.systemPrompt = p; res.reconnectVoice = true; }
  }

  if (u.thinker) {
    const next: { providerID?: string; modelID?: string } = { ...c.ai.thinker };
    let ok = true;
    for (const k of ['providerID', 'modelID'] as const) {
      const v = u.thinker[k];
      if (v === undefined) continue;
      const t = v.trim();
      if (t && !ID_RE.test(t)) { res.errors.push(`"${t}" is not a valid ${k === 'providerID' ? 'provider' : 'model'} id.`); ok = false; continue; }
      if (t) next[k] = t; else delete next[k];
    }
    if (ok && (next.providerID !== c.ai.thinker?.providerID || next.modelID !== c.ai.thinker?.modelID)) {
      c.ai.thinker = next.providerID || next.modelID ? next : undefined;
      res.thinker = true;
    }
  }

  if (u.brain !== undefined) {
    const parsed = parseBrainSetting(u.brain);
    if (!parsed.ok) res.errors.push(parsed.error);
    else if (JSON.stringify(parsed.brain ?? null) !== JSON.stringify(c.ai.brain ?? null)) {
      if (parsed.brain) c.ai.brain = parsed.brain; else delete c.ai.brain;
      res.brain = true;
    }
  }

  if (u.harness !== undefined) {
    const parsed = parseHarnessSetting(u.harness);
    if (!parsed.ok) res.errors.push(parsed.error);
    else if (parsed.harness === null) delete c.ai.harness;
    else c.ai.harness = parsed.harness;
  }

  if (u.awareness) {
    const cur = c.awareness ?? { ...DEFAULT_AWARENESS_CONFIG };
    for (const key of ['enabled', 'urls'] as const) {
      const v = u.awareness[key];
      if (v === undefined) continue;
      if (typeof v !== 'boolean') { res.errors.push(`awareness.${key} must be true or false.`); continue; }
      if (cur[key] !== v) { cur[key] = v; res.awareness = true; }
    }
    c.awareness = cur;
  }

  if (u.opencode && 'port' in u.opencode) {
    const raw = u.opencode.port;
    const cleared = raw === null || raw === undefined || (typeof raw === 'string' && raw.trim() === '');
    const p = cleared ? undefined : toPort(raw);
    if (!cleared && p === null) res.errors.push(`opencode port must be a whole number from ${PORT_MIN} to ${PORT_MAX}, or empty to pick one automatically.`);
    else if ((p ?? undefined) !== c.opencode?.port) {
      c.opencode = p == null ? {} : { port: p };
      res.restart.push('opencode port');
    }
  }

  if (u.agents) {
    const { agents, rejected } = applyAgentsUpdate(c.agents, u.agents);
    c.agents = agents;
    if (rejected.length) res.errors.push(...rejected.map(r => `Agent ${r}`));
    res.brain = true; // Brain tool list depends on enabled agents
  }
  return res;
}
