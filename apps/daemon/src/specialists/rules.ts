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

/** The shipped rules that apply to a specialist at this level: a read-only one gets no script allows. */
export function defaultRulesFor(permission: SpecialistPermission): NewRule[] {
  if (permission !== 'readonly') return DEFAULT_RULES;
  return DEFAULT_RULES.filter((rule) => rule.kind !== 'shell' || READ_ONLY_COMMANDS.includes(rule.pattern));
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

function ruleMatchesPart(rule: PolicyRule, request: JudgeRequest, part: string): boolean {
  if (rule.kind !== request.kind) return false;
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
