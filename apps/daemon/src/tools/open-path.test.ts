import { describe, it, expect } from 'vitest';
import { defaultEditor, editorCommand, normalizeEditor } from './open-path';

const none = () => false;
const all = () => true;

describe('editorCommand', () => {
  it('jumps to a line through the URL scheme for VS Code-family editors', () => {
    expect(editorCommand('vscode', '/p/My App/a.ts', { line: 40, isDir: false, hasCli: none }))
      .toEqual({ cmd: 'open', args: ['vscode://file/p/My%20App/a.ts:40'] });
    expect(editorCommand('cursor', '/p/app', { line: 40, isDir: true, hasCli: none }))
      .toEqual({ cmd: 'open', args: ['cursor://file/p/app'] });
  });

  it('uses zed and xed when installed, and falls back to the app otherwise', () => {
    expect(editorCommand('zed', '/p/a.rs', { line: 7, isDir: false, hasCli: all })).toEqual({ cmd: 'zed', args: ['/p/a.rs:7'] });
    expect(editorCommand('xcode', '/p/a.swift', { line: 7, isDir: false, hasCli: all })).toEqual({ cmd: 'xed', args: ['--line', '7', '/p/a.swift'] });
    expect(editorCommand('zed', '/p/a.rs', { line: 7, isDir: false, hasCli: none })).toEqual({ cmd: 'open', args: ['-a', 'Zed', '/p/a.rs'] });
  });

  it('opens terminals on the folder', () => {
    expect(editorCommand('iterm', '/p/app/src/a.ts', { isDir: false, hasCli: none })).toEqual({ cmd: 'open', args: ['-a', 'iTerm', '/p/app/src'] });
    expect(editorCommand('terminal', '/p/app', { isDir: true, hasCli: none })).toEqual({ cmd: 'open', args: ['-a', 'Terminal', '/p/app'] });
  });

  it('ignores a nonsense line', () => {
    expect(editorCommand('vscode', '/p/a.ts', { line: 0, isDir: false, hasCli: none }).args[0]).toBe('vscode://file/p/a.ts');
  });
});

describe('normalizeEditor / defaultEditor', () => {
  it('understands spoken names', () => {
    expect(normalizeEditor('VS Code')).toBe('vscode');
    expect(normalizeEditor('code')).toBe('vscode');
    expect(normalizeEditor('iTerm2')).toBe('iterm');
    expect(normalizeEditor('Cursor')).toBe('cursor');
    expect(normalizeEditor('notepad')).toBeNull();
  });

  it('prefers Cursor, then VS Code, among what is installed', () => {
    expect(defaultEditor((app) => app === 'Visual Studio Code' || app === 'Zed')).toBe('vscode');
    expect(defaultEditor(() => false)).toBeNull();
  });
});
