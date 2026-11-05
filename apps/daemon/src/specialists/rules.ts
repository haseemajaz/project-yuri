import path from 'node:path';
import type { DecisionKind, PolicyRule } from '@yuri/memory-engine';
import type { SpecialistPermission } from '@yuri/shared-types';
import { splitCommand, type JudgeRequest } from './hard-lines';

type NewRule = Omit<PolicyRule, 'id' | 'createdAt' | 'source'>;

/** Shell commands that only read. A default allow still refuses the forms of them that write (`unsafeDefault`). */
const READ_ONLY_COMMANDS = [
  'git status', 'git diff', 'git log', 'git show', 'git branch',
  'ls', 'cat', 'rg', 'grep', 'find',
];

/** Shipped free rules; hard-line checks still run before these rules. */
export const DEFAULT_RULES: NewRule[] = [
  { kind: 'read', pattern: '*', decision: 'allow' },
  ...READ_ONLY_COMMANDS.map((pattern) => ({ kind: 'shell' as DecisionKind, pattern, decision: 'allow' as const })),
  // Project scripts run whatever the project says; never free for a read-only specialist (`defaultRulesFor`).
  ...[
    'pnpm test', 'pnpm lint', 'pnpm typecheck', 'pnpm build',
    'pnpm run test', 'pnpm run lint', 'pnpm run typecheck', 'pnpm run build',
    'npm test', 'npm lint', 'npm typecheck', 'npm build',
    'npm run test', 'npm run lint', 'npm run typecheck', 'npm run build',
    'yarn test', 'yarn lint', 'yarn typecheck', 'yarn build',
    'yarn run test', 'yarn run lint', 'yarn run typecheck', 'yarn run build',
    'go test', 'cargo test', 'pytest',
  ].map((pattern) => ({ kind: 'shell' as DecisionKind, pattern, decision: 'allow' as const })),
  ...['node_modules/', 'dist/', '.git/'].map((pattern) => ({
    kind: 'edit' as DecisionKind,
    pattern,
    decision: 'deny' as const,
  })),
];

/** A shipped default's stable id, for switching it off in Team → Rules (kv `specialist_defaults_off`). */
export function defaultRuleKey(rule: Pick<NewRule, 'kind' | 'pattern'>): string {
  return `default:${rule.kind}:${rule.pattern}`;
}

/** The shipped rules that apply to a specialist at this level (a read-only one gets no script allows), minus any the user switched off. */
export function defaultRulesFor(permission: SpecialistPermission, off: ReadonlySet<string> = new Set()): NewRule[] {
  const level = permission !== 'readonly' ? DEFAULT_RULES
    : DEFAULT_RULES.filter((rule) => rule.kind !== 'shell' || READ_ONLY_COMMANDS.includes(rule.pattern));
  return off.size ? level.filter((rule) => !off.has(defaultRuleKey(rule))) : level;
}

const sourceRank = (source: PolicyRule['source']): number => {
  if (source === 'default') return 0;
  if (source === 'user_edit') return 1;
  return 2;
};

function shellPrefixMatches(pattern: string, command: string): boolean {
  const expected = pattern.trim().split(/\s+/).filter(Boolean);
  const actual = command.trim().split(/\s+/).filter(Boolean);
  return expected.length <= actual.length && expected.every((word, index) => word === actual[index]);
}

function pathMatches(rule: PolicyRule, request: JudgeRequest): boolean {
  if (rule.pattern === '*') return true;
  const pattern = rule.pattern.replace(/\/$/, '');
  const prefix = path.resolve(pattern);
  const candidates = request.paths.length ? request.paths : [request.target];
  return candidates.some((candidate) => {
    const absolute = path.resolve(candidate);
    const relative = path.relative(prefix, absolute);
    if (relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))) return true;
    if (rule.source !== undefined && rule.source !== 'default') return false;
    return absolute.split(path.sep).includes(pattern);
  });
}

/** `git branch` flags that only list. Anything else (delete, rename, copy, set upstream…) is not free. */
const BRANCH_LIST_FLAGS = new Set([
  '-a', '--all', '-r', '--remotes', '-v', '-vv', '--verbose', '-l', '--list', '--show-current',
  '--merged', '--no-merged', '--contains', '--no-contains', '--sort', '--color', '--no-color', '--column', '--no-column',
]);

/**
 * Forms of a read-only command that write, delete or run another program, so no allow rule (shipped or the
 * user's) covers them; they go on to Yuri's judgment or to the user: any redirection to a file,
 * `rg --pre`, `find -fprint`/`-delete`/`-exec`, `git … --output`, and `git branch` with anything but listing flags.
 */
function unsafeDefault(part: string): boolean {
  const words = part.trim().split(/\s+/).filter(Boolean);
  if (words.some((word, i) => /^(?:\d?>>?|&>|>\|)/.test(word)
    && !['/dev/null', '/dev/stdout', '/dev/stderr'].includes(word.replace(/^(?:\d?>>?|&>|>\|)/, '') || words[i + 1] || ''))) return true;
  const [head, sub] = words;
  if (head === 'rg' && words.some((w) => /^--pre(?:-glob)?(?:=|$)/.test(w))) return true;
  if (head === 'find' && words.some((w) => /^-(?:delete|exec|execdir|ok|okdir|fprint0?|fprintf|fls)$/i.test(w))) return true;
  if (head === 'git' && words.some((w) => /^--output(?:=|$)|^--ext-diff$/.test(w))) return true;
  if (head === 'git' && sub === 'branch') {
    return words.slice(2).some((w) => !BRANCH_LIST_FLAGS.has(w.split('=')[0]!) && !/^--(?:merged|no-merged|contains|no-contains|sort)=/.test(w));
  }
  return false;
}

/** A tool rule names the tool exactly, or a prefix ending in `*` (`mcp__github__*`). */
function toolMatches(pattern: string, tool: string): boolean {
  return pattern.endsWith('*') ? tool.startsWith(pattern.slice(0, -1)) : tool === pattern;
}

function ruleMatchesPart(rule: PolicyRule, request: JudgeRequest, part: string): boolean {
  if (rule.kind !== request.kind) return false;
  if (rule.kind === 'connector' || rule.kind === 'other') return toolMatches(rule.pattern, request.tool);
  if (rule.kind === 'shell') {
    // Also for the user's own allow rules: "Always fine" on `grep x` was never a yes to `grep x > src/a.ts`.
    if (rule.decision === 'allow' && unsafeDefault(part)) return false;
    return shellPrefixMatches(rule.pattern, part);
  }
  return pathMatches(rule, request);
}

function ordered(matches: PolicyRule[]): PolicyRule[] {
  return matches.sort((left, right) => sourceRank(right.source) - sourceRank(left.source)
    || (left.decision === right.decision ? 0 : left.decision === 'deny' ? -1 : 1)
    || left.createdAt - right.createdAt);
}

/** Returns the highest-priority rule only when it covers the whole request. */
export function matchRule(request: JudgeRequest, rules: PolicyRule[]): PolicyRule | null {
  if (request.kind !== 'shell') {
    return ordered(rules.filter((rule) => ruleMatchesPart(rule, request, request.command ?? request.target)))[0] ?? null;
  }

  const split = splitCommand(request.command ?? request.target);
  if (!split.parseable || split.parts.length === 0) return null;
  const partMatches = split.parts.map((part) => rules.filter((rule) => ruleMatchesPart(rule, request, part)));
  const denies = partMatches.flatMap((matches) => matches.filter((rule) => rule.decision === 'deny'));
  if (denies.length) return ordered(denies)[0];
  if (partMatches.some((matches) => !matches.some((rule) => rule.decision === 'allow'))) return null;
  return ordered(partMatches.map((matches) => ordered(matches.filter((rule) => rule.decision === 'allow'))[0]))[0] ?? null;
}

/** The rules that apply to one specialist's runs: unscoped ones plus its own (never guidance — that goes to the judge). */
export function rulesFor<T extends Pick<PolicyRule, 'kind' | 'specialistId'>>(rules: T[], specialistId: string): T[] {
  return rules.filter((rule) => rule.kind !== 'guidance' && (!rule.specialistId || rule.specialistId === specialistId));
}

/** The user's guidance notes for one specialist's judge prompt. */
export function guidanceFor(rules: Pick<PolicyRule, 'kind' | 'specialistId' | 'pattern'>[], specialistId: string): string[] {
  return rules.filter((rule) => rule.kind === 'guidance' && (!rule.specialistId || rule.specialistId === specialistId)).map((rule) => rule.pattern);
}

export type RuleKindInput = 'shell' | 'edit' | 'read' | 'connector' | 'other' | 'guidance';
export interface RuleInput { kind: RuleKindInput; pattern: string; decision: 'allow' | 'deny'; specialistId?: string | null }

/**
 * Checks a rule the user typed (Team → Rules) and returns it in its stored shape. The same breadth limits as a
 * verdict: one simple command, never a writing form of it on an allow; an absolute folder that is not `/` or the
 * home folder itself; a tool name (a trailing `*` for a prefix, never `*` alone); guidance up to 300 characters.
 * Hard lines are checked before any rule, so none of these can allow what they forbid.
 */
export function validateRuleInput(input: unknown, home: string): { ok: true; rule: RuleInput } | { ok: false; error: string } {
  const o = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const kind = o.kind;
  const raw = typeof o.pattern === 'string' ? o.pattern.trim() : '';
  const decision = o.decision === 'deny' ? 'deny' : o.decision === 'allow' ? 'allow' : null;
  const specialistId = typeof o.specialistId === 'string' && o.specialistId ? o.specialistId : null;
  if (!['shell', 'edit', 'read', 'connector', 'other', 'guidance'].includes(kind as string)) return { ok: false, error: 'Choose what the rule is about.' };
  if (!raw) return { ok: false, error: 'The rule is empty.' };
  if (kind === 'guidance') {
    if (raw.length > 300) return { ok: false, error: 'Keep a guidance rule under 300 characters.' };
    return { ok: true, rule: { kind, pattern: raw.replace(/\s+/g, ' '), decision: 'deny', specialistId } };
  }
  if (!decision) return { ok: false, error: 'Choose Allow or Never.' };
  if (kind === 'shell') {
    const split = splitCommand(raw);
    if (raw.length > 120 || !split.parseable || split.parts.length !== 1) return { ok: false, error: 'Use one simple command, without ;, &&, | or $( ).' };
    const part = split.parts[0]!;
    if (decision === 'allow' && unsafeDefault(part)) return { ok: false, error: 'That form of the command can write or run something else, so it always asks.' };
    return { ok: true, rule: { kind, pattern: part, decision, specialistId } };
  }
  if (kind === 'edit' || kind === 'read') {
    const expanded = raw.replace(/^~(?=\/|$)/, home);
    if (!path.isAbsolute(expanded)) return { ok: false, error: 'Use a full folder path, like /Users/you/project/docs.' };
    const resolved = path.resolve(expanded);
    if (resolved === path.parse(resolved).root || resolved === path.resolve(home)) return { ok: false, error: 'That folder is too broad for a rule.' };
    return { ok: true, rule: { kind, pattern: resolved, decision, specialistId } };
  }
  if (!/^[A-Za-z0-9_.:-]+\*?$/.test(raw) || raw === '*' || raw.length > 120) return { ok: false, error: 'Use a tool name, like mcp__github__get_issue (a trailing * for a prefix).' };
  return { ok: true, rule: { kind: kind as 'connector' | 'other', pattern: raw, decision, specialistId } };
}

/** Adds package scripts from the small project-script allow-list. */
export function projectScriptRules(
  folder: string,
  readJson: (filePath: string) => unknown,
): NewRule[] {
  let packageJson: unknown;
  try {
    packageJson = readJson(path.join(folder, 'package.json'));
  } catch {
    return [];
  }
  const scripts = packageJson && typeof packageJson === 'object'
    ? (packageJson as { scripts?: unknown }).scripts
    : undefined;
  if (!scripts || typeof scripts !== 'object') return [];

  const rules: NewRule[] = [];
  for (const script of ['test', 'lint', 'typecheck', 'build', 'check']) {
    if (typeof (scripts as Record<string, unknown>)[script] !== 'string') continue;
    for (const manager of ['pnpm', 'npm', 'yarn']) {
      rules.push({ kind: 'shell', pattern: `${manager} run ${script}`, decision: 'allow' });
    }
  }
  return rules;
}

/** Grants only edit requests whose every real path remains within a granted folder. */
export function folderGrant(
  request: JudgeRequest,
  specialist: { permission: SpecialistPermission; folders: string[] },
  realpath: (value: string) => string,
): boolean {
  if (specialist.permission !== 'edits' || request.kind !== 'edit' || request.paths.length === 0) return false;
  const resolve = (value: string) => {
    const absolute = path.resolve(value);
    let probe = absolute;
    const suffix: string[] = [];
    while (true) {
      try {
        return path.resolve(realpath(probe), ...suffix.reverse());
      } catch {
        const parent = path.dirname(probe);
        if (parent === probe) return absolute;
        suffix.push(path.basename(probe));
        probe = parent;
      }
    }
  };
  const roots = specialist.folders.map(resolve);
  return request.paths.every((value) => {
    const target = resolve(value);
    return roots.some((root) => target === root || target.startsWith(`${root}${path.sep}`));
  });
}
