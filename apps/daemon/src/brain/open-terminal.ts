import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/**
 * The script the tab runs, written to the 0700 temp dir. It `exec`s opencode, so the password
 * lives only in opencode's environment: neither the tab's interactive shell nor the typed line
 * ever holds it. Reading it from the 0600 file and deleting the directory happen inside the
 * script; a missing/unreadable file fails visibly instead of starting opencode with an empty
 * password. The password value itself never appears here.
 */
export function terminalScript(command: string, passwordFile: string, tempDir: string): string {
  return `[ -r ${q(passwordFile)} ] || { echo "Yuri: the opencode password file is missing" >&2; exit 1; }\n`
    + `OPENCODE_PASSWORD="$(cat ${q(passwordFile)})"; rm -rf ${q(tempDir)}; export OPENCODE_PASSWORD\n`
    + `exec ${command}\n`;
}

/**
 * The line typed into the new tab (openTab already prefixes `cd '<dir>' && `). The user's login
 * shell may be fish, csh or anything else, so the POSIX script is never parsed by it: the line
 * only hands a quoted path to /bin/sh, which reads the same in every shell.
 */
export function terminalLine(scriptFile: string): string {
  return `/bin/sh ${q(scriptFile)}`;
}

export interface OpenTerminalDeps {
  openTab(cwd: string, command: string): Promise<'ok' | 'denied' | 'failed'>;
  tmpRoot?: string;
  /** How long a directory the tab never consumed may linger. */
  sweepMs?: number;
}

/**
 * Write the password and the script to a 0700 dir (0600 files), open the tab, and remove the dir on any failure
 * (and after `sweepMs` if the tab never ran the line). `command` is opencodeBrain.openInTerminalCommand's.
 */
export async function openInTerminalTab(
  deps: OpenTerminalDeps,
  args: { command: string; password: string; directory: string },
): Promise<'ok' | 'denied' | 'failed'> {
  // openTab already cds; drop the command's own duplicate.
  const prefix = `cd ${q(args.directory)} && `;
  const command = args.command.startsWith(prefix) ? args.command.slice(prefix.length) : args.command;
  const dir = fs.mkdtempSync(path.join(deps.tmpRoot ?? os.tmpdir(), 'yuri-term-'));
  const cleanup = () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* already gone */ } };
  try {
    fs.chmodSync(dir, 0o700);
    const file = path.join(dir, 'pw');
    fs.writeFileSync(file, args.password, { mode: 0o600 });
    fs.chmodSync(file, 0o600);
    const script = path.join(dir, 'run.sh');
    fs.writeFileSync(script, terminalScript(command, file, dir), { mode: 0o600 });
    fs.chmodSync(script, 0o600);
    const r = await deps.openTab(args.directory, terminalLine(script));
    if (r === 'ok') setTimeout(cleanup, deps.sweepMs ?? 5 * 60_000).unref();
    else cleanup();
    return r;
  } catch (err) {
    cleanup();
    throw err;
  }
}
