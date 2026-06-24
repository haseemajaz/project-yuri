import { execSync } from 'child_process';

const WHITELIST_PREFIXES = [
  'ls', 'pwd', 'echo', 'cat', 'head', 'tail', 'which', 'date',
  'ps', 'df', 'du', 'who', 'w', 'uptime', 'env',
  'sw_vers', 'system_profiler', 'uname', 'find', 'python3',
  'open', 'opencode', 'top',
  'git', 'npm', 'pnpm', 'npx', 'yarn', 'node', 'tsc', 'deno', 'bun',
  'mkdir', 'touch', 'cp', 'mv', 'grep', 'rg', 'sed', 'awk', 'wc', 'sort', 'uniq', 'diff', 'tree',
  'cargo', 'make', 'jq', 'curl',
];

const DENY_PATTERNS: RegExp[] = [
  /\bsudo\b/i,
  /\bsu\b\s/i,
  /\brm\s+.*-[a-z]*[rf]/i,        // rm with -r/-f/-rf/--recursive/--force
  /\bmkfs/i,
  /\bdd\s+if=/i,
  /:\(\)\s*\{/,                    // fork bomb :(){
  /\b(shutdown|reboot|halt)\b/i,
  /\bchmod\s+.*-R.*777/i,
  /(^|\s)>>?\s*\//,                // redirect to an absolute root path
  /\|\s*(sh|bash)\b/i,             // pipe to a shell
  /\bkillall\b/i,
];

/** True if the command matches a hard-denied destructive pattern. Always refused. */
export function isDenied(command: string): boolean {
  return DENY_PATTERNS.some((re) => re.test(command));
}

/** Splits a command on the shell operators &&, ||, ;, | into trimmed non-empty segments. */
export function splitCommandSegments(command: string): string[] {
  return command
    .split(/&&|\|\||;|\|/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function baseIsAllowed(base: string): boolean {
  return WHITELIST_PREFIXES.some((p) => base === p || base.startsWith(p + '/'));
}

/** True only if EVERY command segment's base command is in the allowlist. */
export function isWhitelisted(command: string): boolean {
  const segments = splitCommandSegments(command);
  if (segments.length === 0) return false;
  return segments.every((seg) => baseIsAllowed(seg.split(/\s+/)[0]));
}

export function runShellCommand(command: string, timeout = 10000): string {
  if (isDenied(command)) {
    return `Error: Command refused (matched safety denylist): ${command}`;
  }
  if (!isWhitelisted(command)) {
    const offending = splitCommandSegments(command)
      .map((s) => s.split(/\s+/)[0])
      .find((base) => !baseIsAllowed(base)) ?? command.split(/\s+/)[0];
    return `Error: Command not in whitelist: ${offending}`;
  }
  try {
    return execSync(command, { timeout, encoding: 'utf-8', maxBuffer: 1024 * 1024 }).trim();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return `Error: ${message}`;
  }
}
