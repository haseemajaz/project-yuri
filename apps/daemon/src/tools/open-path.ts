import { execSync, execFile } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { findExecutable } from '../system-path';

export const EDITORS = ['vscode', 'cursor', 'windsurf', 'zed', 'xcode', 'terminal', 'iterm', 'ghostty'] as const;
export type Editor = (typeof EDITORS)[number];

/** Editors that take a `<scheme>://file/<path>:<line>` URL — no CLI on PATH needed,
 *  which matters because a Finder-launched Yuri never has `code` on PATH. */
const URL_SCHEMES: Partial<Record<Editor, string>> = { vscode: 'vscode', cursor: 'cursor', windsurf: 'windsurf' };
const APP_NAMES: Record<Editor, string> = {
  vscode: 'Visual Studio Code', cursor: 'Cursor', windsurf: 'Windsurf', zed: 'Zed', xcode: 'Xcode',
  terminal: 'Terminal', iterm: 'iTerm', ghostty: 'Ghostty',
};

/** Which editor app is installed, for when the user names none. */
export function defaultEditor(installed: (app: string) => boolean = (app) => fs.existsSync(`/Applications/${app}.app`)): Editor | null {
  for (const e of ['cursor', 'vscode', 'windsurf', 'zed'] as const) if (installed(APP_NAMES[e])) return e;
  return null;
}

/** Spoken names → editor ids ("VS Code", "code", "iTerm2"). */
export function normalizeEditor(name: string | undefined): Editor | null {
  const n = (name ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!n) return null;
  if (n === 'code' || n.startsWith('vscode') || n === 'visualstudiocode') return 'vscode';
  if (n.startsWith('iterm')) return 'iterm';
  return (EDITORS as readonly string[]).includes(n) ? (n as Editor) : null;
}

/**
 * The command that opens `target` in `editor`, at `line` where the editor can.
 * Pure (the caller says which CLIs exist) so every mapping is tested. Terminals
 * open on the folder — a file's own directory.
 */
export function editorCommand(
  editor: Editor,
  target: string,
  opts: { line?: number; isDir: boolean; hasCli: (name: string) => boolean },
): { cmd: string; args: string[] } {
  const line = opts.line && opts.line > 0 ? Math.floor(opts.line) : undefined;
  const scheme = URL_SCHEMES[editor];
  if (scheme) {
    // encodeURI keeps the slashes but escapes spaces and the like.
    return { cmd: 'open', args: [`${scheme}://file${encodeURI(target)}${line && !opts.isDir ? `:${line}` : ''}`] };
  }
  if (editor === 'zed' && opts.hasCli('zed')) return { cmd: 'zed', args: [line && !opts.isDir ? `${target}:${line}` : target] };
  if (editor === 'xcode' && opts.hasCli('xed')) return { cmd: 'xed', args: line && !opts.isDir ? ['--line', String(line), target] : [target] };
  const isTerminal = editor === 'terminal' || editor === 'iterm' || editor === 'ghostty';
  return { cmd: 'open', args: ['-a', APP_NAMES[editor], isTerminal && !opts.isDir ? path.dirname(target) : target] };
}

/** Open a file (at a line) or folder in an editor or terminal. */
export function openInEditor(filePath: string, line?: number, editorName?: string): Promise<string> {
  const target = path.resolve(filePath);
  if (!fs.existsSync(target)) return Promise.resolve(`Error: ${target} does not exist.`);
  const named = normalizeEditor(editorName);
  if (editorName && !named) return Promise.resolve(`Error: unknown editor "${editorName}". Known: ${EDITORS.join(', ')}.`);
  const editor = named ?? defaultEditor();
  if (!editor) return Promise.resolve(openPath(target));
  const isDir = fs.statSync(target).isDirectory();
  const { cmd, args } = editorCommand(editor, target, { line, isDir, hasCli: (n) => !!findExecutable(n) });
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: 10_000 }, (err) => {
      if (err) resolve(`Error: could not open in ${APP_NAMES[editor]}: ${err.message}`);
      else resolve(`Opened ${target}${line && !isDir ? ` at line ${line}` : ''} in ${APP_NAMES[editor]}.`);
    });
  });
}

export function openPath(path: string, appName?: string): string {
  try {
    if (appName) {
      execSync(`open -a "${appName.replace(/"/g, '\\"')}" "${path.replace(/"/g, '\\"')}"`, { timeout: 10000 });
    } else {
      execSync(`open "${path.replace(/"/g, '\\"')}"`, { timeout: 10000 });
    }
    return appName ? `Opened ${path} in ${appName}` : `Opened ${path} in default application`;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return `Error: ${message}`;
  }
}
