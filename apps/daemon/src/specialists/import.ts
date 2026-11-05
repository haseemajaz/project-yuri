import { createHash } from 'node:crypto';
import * as path from 'node:path';
import type { Specialist, SpecialistInput } from '@yuri/shared-types';
import type { AgentFacts } from './validate';

export interface ImportOffer {
  path: string;
  kind: 'claude-agent' | 'opencode-agent';
  name: string;
  description: string;
  body: string;
  model?: string;
  sha256: string;
  duplicateOf: string[];
}

type Source = NonNullable<Specialist['source']>;

function hash(text: string): string { return createHash('sha256').update(text).digest('hex'); }

function parseFrontmatter(text: string): { values: Record<string, unknown>; body: string } {
  const match = text.match(/^\uFEFF?---\s*\r?\n([\s\S]*?)\r?\n---\s*(?:\r?\n|$)([\s\S]*)$/);
  if (!match) return { values: {}, body: text.trim() };
  const values: Record<string, unknown> = {};
  let activeList: string | null = null;
  for (const line of match[1]!.split(/\r?\n/)) {
    const item = line.match(/^\s+-\s*(.*?)\s*$/);
    if (item && activeList) {
      const current = Array.isArray(values[activeList]) ? values[activeList] as string[] : [];
      current.push(unquote(item[1]!)); values[activeList] = current; continue;
    }
    const entry = line.match(/^([\w-]+)\s*:\s*(.*?)\s*$/);
    if (!entry) { activeList = null; continue; }
    const key = entry[1]!; const value = entry[2]!;
    if (!value) { values[key] = []; activeList = key; }
    else if (value.startsWith('[') && value.endsWith(']')) {
      values[key] = value.slice(1, -1).split(',').map((part) => unquote(part.trim())).filter(Boolean); activeList = null;
    } else { values[key] = unquote(value); activeList = null; }
  }
  return { values, body: match[2]!.trim() };
}

function unquote(value: string): string {
  const v = value.trim();
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) return v.slice(1, -1);
  return v;
}

function within(file: string, root: string): boolean {
  const relative = path.relative(root, file);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

function walk(dir: string, root: string, list: (dir: string) => string[], realpath: (value: string) => string, depth = 0): string[] {
  if (depth > 4) return [];
  let realDir: string;
  try { realDir = realpath(dir); } catch { return []; }
  if (!within(realDir, root)) return [];
  const files: string[] = [];
  for (const item of list(dir)) {
    const full = path.isAbsolute(item) ? item : path.join(dir, item);
    let realItem: string;
    try { realItem = realpath(full); } catch { continue; }
    if (!within(realItem, root)) continue;
    if (full.toLowerCase().endsWith('.md')) files.push(full);
    else if (!path.extname(full)) files.push(...walk(full, root, list, realpath, depth + 1));
  }
  return files;
}

export function scanImports(d: { home: string; projectDirs: string[]; read: (p: string) => string | null; list: (dir: string) => string[]; realpath: (p: string) => string; dismissed: Set<string> }): ImportOffer[] {
  const offers: ImportOffer[] = [];
  const addMarkdown = (file: string, kind: ImportOffer['kind']) => {
    if (d.dismissed.has(file)) return;
    const raw = d.read(file); if (raw === null) return;
    const { values, body } = parseFrontmatter(raw);
    const name = kind === 'claude-agent' ? values.name : path.basename(file, '.md');
    if (typeof name !== 'string' || !name.trim()) return;
    offers.push({ path: file, kind, name: name.trim(), description: typeof values.description === 'string' ? values.description : '', body, ...(typeof values.model === 'string' ? { model: values.model } : {}), sha256: hash(raw), duplicateOf: [] });
  };
  const home = d.home;
  const walkRoot = (dir: string, kind: ImportOffer['kind']) => {
    try {
      const root = d.realpath(dir);
      for (const file of walk(dir, root, d.list, d.realpath)) addMarkdown(file, kind);
    } catch { /* missing import roots are ignored */ }
  };
  walkRoot(path.join(home, '.claude/agents'), 'claude-agent');
  for (const project of d.projectDirs) walkRoot(path.join(project, '.claude/agents'), 'claude-agent');
  walkRoot(path.join(home, '.config/opencode/agents'), 'opencode-agent');
  walkRoot(path.join(home, '.config/opencode/agent'), 'opencode-agent');
  const configPath = path.join(home, '.config/opencode/opencode.json');
  if (!d.dismissed.has(configPath)) {
    const raw = d.read(configPath);
    if (raw !== null) {
      try {
        const config = JSON.parse(raw) as { agent?: Record<string, unknown> };
        for (const [name, value] of Object.entries(config.agent ?? {})) {
          if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
          const agent = value as Record<string, unknown>;
          if (typeof agent.prompt !== 'string') continue;
          offers.push({ path: configPath, kind: 'opencode-agent', name, description: typeof agent.description === 'string' ? agent.description : '', body: agent.prompt, ...(typeof agent.model === 'string' ? { model: agent.model } : {}), sha256: hash(raw), duplicateOf: [] });
        }
      } catch { /* malformed config is not an import offer */ }
    }
  }
  for (const offer of offers) offer.duplicateOf = offers.filter((other) => other !== offer && other.name.toLocaleLowerCase() === offer.name.toLocaleLowerCase()).map((other) => other.path);
  return offers;
}

export function offerToInput(o: ImportOffer, facts: AgentFacts | undefined): SpecialistInput & { source: Source } {
  const agent = o.kind === 'claude-agent' ? 'claude' : 'opencode';
  const matching = facts?.agent === agent ? facts : undefined;
  const model = (o.model && matching?.models.some((m) => m.id === o.model) ? o.model : undefined) ?? matching?.models[0]?.id ?? o.model ?? 'default';
  const modelFacts = matching?.models.find((m) => m.id === model);
  const permission = matching?.capabilities.enforcedReadonly ? 'readonly' : 'ask';
  return {
    name: o.name,
    goodAt: o.description.trim().slice(0, 160) || 'Imported agent',
    instructions: o.body,
    agent,
    model,
    effort: modelFacts?.efforts.includes('default') ? 'default' : modelFacts?.efforts[0] ?? 'default',
    permission,
    folders: [], connectors: [], skills: [],
    source: { kind: o.kind, path: o.path, importedAt: Date.now(), sha256: o.sha256 },
  };
}

export function changedOnDisk(s: Specialist, read: (p: string) => string | null): boolean {
  if (!s.source) return false;
  const current = read(s.source.path);
  return current !== null && hash(current) !== s.source.sha256;
}
