import path from 'node:path';
import type { DecisionKind } from '@yuri/memory-engine';

export interface JudgeRequest {
  kind: DecisionKind;
  tool: string;
  target: string;
  command?: string;
  paths: string[];
  cwd: string;
  connectorWrite?: boolean;
  /** A web fetch or search tool. */
  network?: boolean;
}

export interface HardLine {
  hit: true;
  reason: string;
}

/**
 * What always asks the user, in words, for Team → Rules (read-only there). Keep in step with `hardLine` and
 * `commandHardLine` below: this list is display only, they are the rule.
 */
export const HARD_LINE_SUMMARY: readonly string[] = [
  'Deleting files (rm, find -delete) or wiping work (git clean, reset --hard)',
  'sudo, kill, launchctl, osascript, keychain tools',
  'The network: curl, wget, ssh, scp, git clone/fetch/pull/push, web fetch and search',
  'Installing packages or tools (npm/pnpm/yarn add, pip install, brew, npx, uvx …)',
  'Secrets: .env, keys, ~/.ssh, ~/.aws, ~/.yuri, ~/.netrc, ~/.npmrc, gh/kube/docker credentials',
  'Anything outside the specialist\'s folders, and commands that can\'t be read safely (eval, $( ), pipes into sh)',
  'Starting sub-agents',
  'Connector writes (sending, posting, creating, deleting in your accounts)',
];

const SUBAGENT = /^(agent|task|invoke_subagent|define_subagent|manage_subagents|browser_subagent|dispatch_subagent|spawn_agent|subagent)$/i;
// Kinds come from EXACT tool names (Claude Code, opencode permission names, agy). A substring test once read
// `mcp__github__merge_pull_request` ("meRGe") and Slack `post_to_channeLS` as reads, which `read *` allows.
const READ_TOOLS = new Set([
  'read', 'glob', 'grep', 'ls', 'list', 'notebookread',
  'view_file', 'view_file_outline', 'view_code_item', 'list_dir', 'grep_search', 'find_by_name', 'codebase_search',
]);
const EDIT_TOOLS = new Set([
  'edit', 'write', 'multiedit', 'notebookedit', 'patch', 'apply_patch',
  'write_to_file', 'replace_file_content', 'multi_replace_file_content',
]);
const SHELL_TOOLS = new Set([
  'bash', 'bashoutput', 'killshell', 'killbash', 'shell', 'run_command', 'send_command_input', 'notebook_execution',
]);
/** Tools that send a request out (a URL or query can carry anything the run has read), like curl. */
const NETWORK_TOOLS = new Set(['webfetch', 'websearch', 'web_fetch', 'web_search', 'read_url_content', 'search_web']);
/** A connector tool whose own name says it only reads (`get_issue`, `listChannels`, `search_messages`). */
const READ_ONLY_LEAF = /^(?:get|list|search|read|find|fetch|query|view|describe|lookup|count)(?:_|[A-Z]|$)/;
const WRITE_WORDS = /write|send|post|create|update|delete|merge|remove|close|publish|upload|move|archive|invite|set|add|charge|pay|transfer/i;
const SEPARATOR = new Set([';', '&&', '||', '|', '\n']);
const REDIRECTS = new Set(['>', '>>', '2>', '&>', '>|']);
const WRAPPERS = new Set([
  'env', 'command', 'builtin', 'exec', 'nohup', 'time', 'nice', 'caffeinate',
  'xargs', 'timeout', 'gtimeout',
]);


function objectValue(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object'
    ? value as Record<string, unknown>
    : {};
}

function absolutePath(value: string, cwd: string, home: string): string {
  const expanded = value.trim()
    .replace(/^~(?=\/|$)/, home)
    .replace(/\$HOME(?=\/|$)/g, home)
    .replace(/\$\{HOME\}/g, home);
  return path.normalize(path.isAbsolute(expanded) ? expanded : path.resolve(cwd, expanded));
}

function collectPaths(value: unknown): string[] {
  const object = objectValue(value);
  const paths: string[] = [];
  for (const [key, child] of Object.entries(object)) {
    const pathKey = /(?:path|file|directory|folder|cwd|resource)/i.test(key);
    if (typeof child === 'string' && pathKey) {
      paths.push(child);
    } else if (Array.isArray(child) && pathKey) {
      // Every entry counts: checking only the first let `[in-folder/a.ts, ~/.zshrc]` through the folder grant.
      for (const entry of child) {
        if (typeof entry === 'string') paths.push(entry);
        else paths.push(...collectPaths(entry));
      }
    } else if (child && typeof child === 'object') {
      paths.push(...collectPaths(child));
    }
  }
  return paths;
}

/** Converts supported agent tool payloads into the shared request shape. */
export function normalizeRequest(
  toolName: string,
  input: unknown,
  cwd: string,
  home: string,
): JudgeRequest {
  const inputObject = objectValue(input);
  const name = toolName.trim().toLowerCase();
  // `mcp__<server>__<tool>` (Claude Code): an outside MCP server is a connector; Yuri's own `yuri` server
  // (recall, remember, ask…) is not, and the hub still asks for its connector writes itself.
  const mcp = /^mcp__([^_]+(?:_[^_]+)*?)__(.+)$/.exec(toolName.trim());
  const hubTool = /connected_tool|connector/.test(name);
  let kind: DecisionKind = SUBAGENT.test(toolName)
    ? 'subagent'
    : EDIT_TOOLS.has(name)
      ? 'edit'
      : READ_TOOLS.has(name)
        ? 'read'
        : SHELL_TOOLS.has(name)
          ? 'shell'
          : (mcp && mcp[1] !== 'yuri') || hubTool
            ? 'connector'
            : 'other';
  const command = typeof inputObject.command === 'string'
    ? inputObject.command
    : typeof inputObject.cmd === 'string'
      ? inputObject.cmd
      : typeof inputObject.script === 'string'
        ? inputObject.script
        : undefined;
  if (kind === 'other' && command !== undefined) kind = 'shell';

  const rawPaths = [
    ...collectPaths(input),
    ...(typeof inputObject.path === 'string' ? [inputObject.path] : []),
    ...(typeof inputObject.file_path === 'string' ? [inputObject.file_path] : []),
  ];
  const paths = [...new Set(rawPaths.map((value) => absolutePath(value, cwd, home)))];
  const target = command ?? (paths.join(', ') || toolName);
  return {
    kind,
    tool: toolName,
    target,
    ...(command ? { command } : {}),
    paths,
    cwd: absolutePath(cwd, cwd, home),
    connectorWrite: kind === 'connector' && connectorWrites(mcp ? mcp[2]! : toolName, hubTool, input),
    ...(NETWORK_TOOLS.has(name) ? { network: true } : {}),
  };
}

/**
 * Whether a connector call may change something. An outside MCP tool is a write unless its own name
 * starts with a read verb; Yuri's hub wrapper names the real tool in its input, so that is read too.
 * Unsure reads as a write: a write always asks the user.
 */
function connectorWrites(leaf: string, hubTool: boolean, input: unknown): boolean {
  if (hubTool) return WRITE_WORDS.test(`${leaf} ${JSON.stringify(input ?? '')}`);
  return !READ_ONLY_LEAF.test(leaf) || WRITE_WORDS.test(leaf.replace(READ_ONLY_LEAF, ''));
}

function tokenize(command: string): { tokens: string[]; parseable: boolean } {
  const tokens: string[] = [];
  let buffer = '';
  let quote = '';
  let escaped = false;

  const flush = () => {
    if (buffer) tokens.push(buffer);
    buffer = '';
  };

  for (let index = 0; index < command.length; index += 1) {
    const char = command[index];
    if (escaped) {
      buffer += char;
      escaped = false;
      continue;
    }
    if (char === '\\' && quote !== "'") {
      buffer += char;
      escaped = true;
      continue;
    }
    if (quote) {
      buffer += char;
      if (char === quote) quote = '';
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      buffer += char;
      continue;
    }

    const redirect = ['2>', '&>', '>>', '>|', '>'].find((operator) => {
      if (!command.startsWith(operator, index)) return false;
      return true;
    });
    const separator = ['&&', '||'].find((operator) => command.startsWith(operator, index));
    if (redirect || separator || SEPARATOR.has(char)) {
      flush();
      if (redirect) {
        tokens.push(redirect);
        index += redirect.length - 1;
      } else if (separator) {
        tokens.push(separator);
        index += separator.length - 1;
      } else {
        tokens.push(char);
      }
      continue;
    }
    buffer += char;
  }

  if (quote || escaped) return { tokens: [], parseable: false };
  flush();
  return { tokens, parseable: true };
}

function hasInlineCode(head: string, args: string[], rawPart: string): boolean {
  if (['python', 'python3'].includes(head) && args.includes('-c')) return true;
  if (head === 'perl' && args.some((arg) => /^-(?:.*[eEi].*)$/.test(arg))) return true;
  if (head === 'ruby' && args.includes('-e')) return true;
  if (head === 'node' && args.some((arg) => ['-e', '--eval', '-p', '--print'].includes(arg))) return true;
  if (head === 'deno' && args[0] === 'eval') return true;
  if (head === 'bun' && args.includes('-e')) return true;
  if (head === 'osascript' && args.includes('-e')) return true;
  if (['bash', 'sh', 'zsh', 'fish', 'dash', 'ksh', 'tcsh'].includes(head) && args.includes('-c')) return true;
  if (['vim', 'nvim', 'vi', 'ex'].includes(head)
    && args.some((arg) => arg === '-c' || arg === '--cmd' || (arg.startsWith('+') && arg.length > 1))) return true;
  if (head === 'emacs' && args.some((arg) => arg === '--eval' || arg === '-batch')) return true;
  if ((head === 'source' || head === '.') && args.length > 0) return true;
  return head === 'awk' && /\bsystem\s*\(/.test(rawPart);
}

function hasOpaqueSyntax(command: string): boolean {
  if (/`|\$\s*\(|<<|\beval\b/i.test(command)) return true;
  const parsed = tokenize(command);
  if (!parsed.parseable) return true;
  let current: string[] = [];
  const parts: string[] = [];
  for (const token of parsed.tokens) {
    if (SEPARATOR.has(token)) {
      if (current.length) parts.push(current.join(' ').trim());
      current = [];
    } else {
      current.push(token);
    }
  }
  if (current.length) parts.push(current.join(' ').trim());
  return parts.some((part) => {
    const words = shellWords(part);
    const { head, args } = commandHead(words);
    return hasInlineCode(head, args, part);
  });
}

/** Splits commands conservatively; syntax whose effects are opaque is unparseable. */
export function splitCommand(command: string): { parts: string[]; parseable: boolean } {
  if (hasOpaqueSyntax(command)) return { parts: [], parseable: false };
  const parsed = tokenize(command);
  if (!parsed.parseable) return { parts: [], parseable: false };

  const parts: string[] = [];
  let current: string[] = [];
  for (const token of parsed.tokens) {
    if (SEPARATOR.has(token)) {
      if (current.length) parts.push(current.map((token) => token.trim()).filter(Boolean).join(' '));
      current = [];
    } else {
      current.push(token);
    }
  }
  if (current.length) parts.push(current.map((token) => token.trim()).filter(Boolean).join(' '));

  if (/\|\s*(?:ba)?sh\b/i.test(command)) return { parts: [], parseable: false };
  return { parts, parseable: true };
}

function within(candidate: string, roots: string[]): boolean {
  return roots.some((root) => candidate === root || candidate.startsWith(`${root}${path.sep}`));
}

function resolvedPath(value: string, cwd: string, home: string, realpath: (value: string) => string): string {
  const absolute = absolutePath(value, cwd, home);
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
}

function shellWords(command: string): string[] {
  return command.trim().split(/\s+/).filter(Boolean).map((word) => {
    const unquoted = word.replace(/^['"]|['"]$/g, '');
    return unquoted.replace(/^\\(?=[A-Za-z])/, '');
  });
}

function commandHead(words: string[]): { head: string; args: string[] } {
  let args = [...words];
  while (args.length && /^[A-Za-z_][\w]*=/.test(args[0])) args.shift();
  if (!args.length) return { head: '', args: [] };

  args[0] = path.basename(args[0].replace(/^\\/, ''));
  let head = args[0].toLowerCase();
  args = args.slice(1);
  while (WRAPPERS.has(head)) {
    if (head === 'xargs') {
      const valueOptions = new Set(['-a', '-d', '-E', '-I', '-L', '-n', '-P', '-s', '-x']);
      while (args.length) {
        if (args[0] === '--') {
          args.shift();
          break;
        }
        const option = args.shift()!;
        if (!option.startsWith('-')) {
          args.unshift(option);
          break;
        }
        if (valueOptions.has(option) && args.length) args.shift();
      }
      if (!args.length) return { head: 'xargs', args: [] };
    } else if (head === 'env') {
      while (args.length) {
        if (args[0] === '--') {
          args.shift();
          break;
        }
        if (args[0] === '-i' || args[0] === '--ignore-environment') {
          args.shift();
          continue;
        }
        if (['-u', '--unset', '-C', '--chdir', '-S', '--split-string', '-a', '--argv0'].includes(args[0])) {
          args.splice(0, Math.min(2, args.length));
          continue;
        }
        if (args[0].startsWith('-')) {
          args.shift();
          continue;
        }
        if (/^[A-Za-z_][\w]*=/.test(args[0])) {
          args.shift();
          continue;
        }
        break;
      }
    } else {
      const valueOptions = head === 'timeout' || head === 'gtimeout'
        ? new Set(['-k', '--kill-after', '-s', '--signal'])
        : head === 'nice'
          ? new Set(['-n', '--adjustment'])
          : head === 'caffeinate'
            ? new Set(['-t', '-w'])
            : head === 'time'
              ? new Set(['-f', '--format', '-o', '--output'])
              : new Set(['-a']);
      while (args.length && args[0].startsWith('-')) {
        const option = args.shift()!;
        if (valueOptions.has(option) && args.length) args.shift();
      }
      if ((head === 'timeout' || head === 'gtimeout' || head === 'nice')
        && args[0] && /^\d/.test(args[0])) args.shift();
    }
    if (!args.length) return { head, args: [] };
    head = path.basename(args.shift()!.replace(/^\\/, '')).toLowerCase();
  }
  return { head, args };
}

function hasFindAction(words: string[]): boolean {
  return words.some((word) => ['-delete', '-exec', '-execdir', '-ok', '-okdir'].includes(word.toLowerCase()));
}

function gitArguments(args: string[]): { subcommand: string; args: string[]; directories: string[]; config: string[] } {
  const remaining = [...args];
  const directories: string[] = [];
  const config: string[] = [];
  while (remaining.length) {
    const option = remaining[0];
    if (option === '-C' || option === '-c' || option === '--git-dir' || option === '--work-tree' || option === '--namespace') {
      remaining.shift();
      const value = remaining.shift();
      if (value === undefined) return { subcommand: '', args: [], directories, config };
      if (option === '-C') directories.push(value);
      if (option === '-c') config.push(value);
      continue;
    }
    if (option.startsWith('--git-dir=') || option.startsWith('--work-tree=') || option.startsWith('--namespace=')) {
      remaining.shift();
      continue;
    }
    if (['--no-pager', '-P', '--bare'].includes(option)) {
      remaining.shift();
      continue;
    }
    break;
  }
  return { subcommand: (remaining.shift() ?? '').toLowerCase(), args: remaining, directories, config };
}

function riskyGitConfig(key: string): boolean {
  const name = key.split('=', 1)[0];
  return /^core\.(?:pager|editor|sshcommand)$/i.test(name) || /^alias\./i.test(name);
}

function commandHardLine(command: string): string | null {
  const words = shellWords(command);
  const { head, args } = commandHead(words);
  if (!head) return null;
  if (WRAPPERS.has(head)) return 'uses an unclassified command wrapper';
  if (head === 'sudo') return 'runs sudo';
  if (head === 'find' && hasFindAction(args)) return 'deletes or runs commands';
  if (/^(rm|rmdir|kill|pkill|launchctl|osascript|security|op)$/.test(head)) {
    return /^(rm|rmdir)$/.test(head) ? 'deletes files' : `runs ${head}`;
  }
  if (/^(curl|wget|ssh|scp|nc)$/.test(head)) return 'uses the network';
  if (head === 'git') {
    const parsed = gitArguments(args);
    if (parsed.config.some(riskyGitConfig)) return 'changes how git runs commands';
    if (parsed.subcommand === 'config') {
      const key = parsed.args.find((arg) => !arg.startsWith('-')) ?? '';
      if (riskyGitConfig(key)) return 'changes how git runs commands';
    }
    if (['clone', 'fetch', 'pull', 'ls-remote'].includes(parsed.subcommand)
      || (parsed.subcommand === 'submodule' && parsed.args[0]?.toLowerCase() === 'update')
      || (parsed.subcommand === 'remote' && parsed.args[0]?.toLowerCase() === 'add')) {
      return 'uses the network';
    }
    const rest = parsed.args.map((arg) => arg.toLowerCase());
    if (parsed.subcommand === 'clean'
      || (parsed.subcommand === 'reset' && rest.includes('--hard'))
      || (parsed.subcommand === 'checkout' && rest[0] === '--')
      || (parsed.subcommand === 'branch' && rest.includes('-d'))
      || parsed.subcommand === 'push') return 'changes or sends repository data';
  }
  if (head === 'rsync' && args.some((arg) => /^[^/]+:.+/.test(arg))) return 'uses the network';
  if (head === 'gh' && ['pr', 'release'].includes(args[0]?.toLowerCase())) return 'publishes or changes a remote';
  if (['npm', 'pnpm', 'yarn'].includes(head) && ['publish', 'install', 'add', 'i'].includes(args[0]?.toLowerCase())) return 'publishes or installs packages';
  if (['docker', 'podman'].includes(head)
    && !['ps', 'images', 'inspect', 'logs', 'version', 'info'].includes(args[0]?.toLowerCase() ?? '')) {
    return 'runs a container command';
  }
  if (['pip', 'pip3', 'pipx'].includes(head) && args[0]?.toLowerCase() === 'install') return 'installs or downloads code';
  if (head === 'uv' && (args[0]?.toLowerCase() === 'add'
    || (args[0]?.toLowerCase() === 'pip' && args[1]?.toLowerCase() === 'install'))) return 'installs or downloads code';
  if (['uvx', 'npx', 'bunx'].includes(head)) return 'installs or downloads code';
  if (head === 'brew' && ['install', 'upgrade', 'reinstall', 'tap'].includes(args[0]?.toLowerCase())) return 'installs or downloads code';
  if (head === 'gem' && args[0]?.toLowerCase() === 'install') return 'installs or downloads code';
  if (head === 'cargo' && args[0]?.toLowerCase() === 'install') return 'installs or downloads code';
  if (head === 'go' && ['install', 'get'].includes(args[0]?.toLowerCase())) return 'installs or downloads code';
  if (['pnpm', 'yarn'].includes(head) && args[0]?.toLowerCase() === 'dlx') return 'installs or downloads code';
  if (head === 'bun' && ['add', 'install'].includes(args[0]?.toLowerCase())) return 'installs or downloads code';
  if (head === 'deno' && args[0]?.toLowerCase() === 'install') return 'installs or downloads code';
  if (head === 'composer' && ['require', 'install'].includes(args[0]?.toLowerCase())) return 'installs or downloads code';
  if (head === 'mint' && args[0]?.toLowerCase() === 'install') return 'installs or downloads code';
  if (head === 'open' && /^https?:/i.test(args[0] ?? '')) return 'opens a network URL';
  if (words.some((word) => /(^|\/)\.env(?:\.|$)|\.(?:pem|key)$/i.test(word))) return 'accesses a secret file';
  return null;
}

function isSecret(value: string, cwd: string, home: string, realpath: (value: string) => string): boolean {
  const target = resolvedPath(value, cwd, home, realpath);
  const resolvedHome = resolvedPath(home, cwd, home, realpath);
  const relative = path.relative(resolvedHome, target);
  return /(^|\/)\.env(?:\.|$)/i.test(target)
    || /\.(?:pem|key)$/i.test(target)
    || /^(?:\.ssh|\.aws|\.yuri|\.kube|\.gnupg|\.docker|\.config\/gh|\.config\/gcloud)(?:\/|$)/.test(relative)
    || /^(?:\.netrc|\.npmrc|\.pypirc|\.git-credentials)$/.test(relative)
    || /^\.config\/opencode\/[^/]+\.json$/.test(relative);
}

function writeTargets(words: string[]): string[] {
  const { head, args } = commandHead(words);
  const targets: string[] = [];
  if (['tee', 'touch', 'mkdir', 'install', 'ln', 'truncate', 'chmod', 'chown', 'mv', 'cp', 'rsync'].includes(head)) {
    targets.push(...args.filter((arg) => !arg.startsWith('-') && !arg.includes('=')));
  }
  if (head === 'dd') {
    const output = args.find((arg) => arg.startsWith('of='));
    if (output) targets.push(output.slice(3));
  }
  if (head === 'sed' && args.some((arg) => /^-i(?:$|.)/.test(arg))) {
    targets.push(...args.filter((arg) => !arg.startsWith('-') && !/^s\//.test(arg)));
  }
  for (let index = 0; index < words.length - 1; index += 1) {
    if (REDIRECTS.has(words[index])) targets.push(words[index + 1]);
  }
  return targets;
}

function redirectedDevices(value: string): boolean {
  return ['/dev/null', '/dev/stdout', '/dev/stderr'].includes(value);
}

/** Checks immutable safety boundaries before rules or a brain may answer. */
export function hardLine(
  request: JudgeRequest,
  specialist: { folders: string[]; home: string },
  realpath: (value: string) => string,
): HardLine | null {
  // Sub-agent tools and connector writes always remain with the user.
  if (request.connectorWrite) return { hit: true, reason: 'connector writes always ask you' };
  if (request.kind === 'subagent' || SUBAGENT.test(request.tool)) return { hit: true, reason: 'sub-agents always ask you' };
  if (request.network) return { hit: true, reason: 'uses the network' };

  const resolve = (value: string, cwd = request.cwd) => resolvedPath(value, cwd, specialist.home, realpath);
  const roots = specialist.folders.map((folder) => resolve(folder));
  const outside = (value: string, cwd = request.cwd) => !within(resolve(value, cwd), roots);

  // Secret paths stay protected regardless of permission level or later rules.
  for (const target of request.paths) {
    if (isSecret(target, request.cwd, specialist.home, realpath)) return { hit: true, reason: 'accesses secrets' };
  }
  if (request.kind === 'read' && isSecret(request.target, request.cwd, specialist.home, realpath)) {
    return { hit: true, reason: 'accesses secrets' };
  }
  // File writes and shell execution may not escape the specialist's folders.
  if (request.kind === 'edit') {
    const escaped = request.paths.find((target) => outside(target));
    if (escaped) return { hit: true, reason: `writes outside its folders: ${escaped}` };
  }

  if (request.kind !== 'shell') return null;
  if (outside(request.cwd)) return { hit: true, reason: `runs outside its folders: ${request.cwd}` };
  const split = splitCommand(request.command ?? request.target);
  if (!split.parseable) return { hit: true, reason: 'command cannot be safely classified' };

  let cwd = request.cwd;
  // Each command in a compound is checked independently; one hard line blocks all.
  for (const part of split.parts) {
    const words = shellWords(part);
    if (!words.length) continue;
    const { head, args } = commandHead(words);
    if (head === 'pushd' || head === 'popd') return { hit: true, reason: 'command cannot be safely classified' };
    if (head === 'cd') {
      let index = 0;
      while (['-L', '-P', '-e', '-@'].includes(args[index] ?? '')) index++;
      if (args[index] === '--') index++;
      const operands = args.slice(index);
      if (operands.length !== 1 || operands[0] === '-') return { hit: true, reason: 'command cannot be safely classified' };
      cwd = absolutePath(operands[0]!, cwd, specialist.home);
      if (outside(cwd)) return { hit: true, reason: `uses a directory outside its folders: ${cwd}` };
      continue;
    }
    if (head === 'git') {
      const parsedGit = gitArguments(args);
      const escapedDirectory = parsedGit.directories.find((directory) => outside(directory, cwd));
      if (escapedDirectory) return { hit: true, reason: `runs outside its folders: ${escapedDirectory}` };
    }
    const reason = commandHardLine(part);
    if (reason) return { hit: true, reason };

    for (const word of words) {
      if (isSecret(word, cwd, specialist.home, realpath)) return { hit: true, reason: 'accesses secrets' };
    }
    for (const target of writeTargets(words)) {
      if (redirectedDevices(target)) continue;
      if (isSecret(target, cwd, specialist.home, realpath)) return { hit: true, reason: 'accesses secrets' };
      if (outside(target, cwd)) return { hit: true, reason: `writes outside its folders: ${target}` };
    }
  }
  return null;
}
