import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { buildProjectBlock, detectProjectFacts, editSection, findProjectRoot, renderProjectFile } from './project-context';

let dir: string;
beforeEach(() => { dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yuri-project-'))); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

const record = { slug: 'app-abc123', rootPath: '/p/app', name: 'app', lastActiveAt: 0 };
const facts = { stack: ['TypeScript', 'React'], packageManager: 'pnpm', branch: 'main' };

describe('findProjectRoot', () => {
  it('climbs to the git root', () => {
    fs.mkdirSync(path.join(dir, '.git'));
    fs.mkdirSync(path.join(dir, 'src', 'deep'), { recursive: true });
    expect(findProjectRoot(path.join(dir, 'src', 'deep'), '/nonexistent-home')).toBe(dir);
  });

  it('uses the folder itself outside git, and refuses home and the scratch workspace', () => {
    expect(findProjectRoot(dir, '/nonexistent-home')).toBe(dir);
    expect(findProjectRoot(dir, dir)).toBeNull();
    fs.mkdirSync(path.join(dir, '.yuri', 'workspace'), { recursive: true });
    expect(findProjectRoot(path.join(dir, '.yuri', 'workspace'), dir)).toBeNull();
  });
});

describe('detectProjectFacts', () => {
  it('reads stack, package manager and branch from files', () => {
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ dependencies: { react: '19' }, devDependencies: { typescript: '5', vitest: '3' } }));
    fs.writeFileSync(path.join(dir, 'pnpm-lock.yaml'), '');
    fs.mkdirSync(path.join(dir, '.git'));
    fs.writeFileSync(path.join(dir, '.git', 'HEAD'), 'ref: refs/heads/feat/voice\n');
    expect(detectProjectFacts(dir)).toEqual({ stack: ['TypeScript', 'React', 'Vitest'], packageManager: 'pnpm', branch: 'feat/voice' });
  });

  it('follows a worktree .git file', () => {
    const gitdir = path.join(dir, 'real-git');
    fs.mkdirSync(gitdir);
    fs.writeFileSync(path.join(gitdir, 'HEAD'), 'ref: refs/heads/wt-branch\n');
    fs.writeFileSync(path.join(dir, '.git'), `gitdir: ${gitdir}\n`);
    fs.writeFileSync(path.join(dir, 'go.mod'), 'module x');
    expect(detectProjectFacts(dir)).toEqual({ stack: ['Go'], packageManager: 'go modules', branch: 'wt-branch' });
  });
});

describe('renderProjectFile', () => {
  it('creates the skeleton, then refreshes only the facts block', () => {
    const first = renderProjectFile(undefined, record, facts);
    expect(first).toContain('# app');
    expect(first).toContain('Branch: main');
    const withNote = editSection(first, 'rules', 'Never push to main').md;
    const refreshed = renderProjectFile(withNote, record, { ...facts, branch: 'dev' });
    expect(refreshed).toContain('Branch: dev');
    expect(refreshed).not.toContain('Branch: main');
    expect(refreshed).toContain('- Never push to main');
  });

  it('adds the block under the title of a hand-written file', () => {
    const out = renderProjectFile('# My notes\n\nkeep this', record, facts);
    expect(out.startsWith('# My notes\n\n<!-- facts')).toBe(true);
    expect(out).toContain('keep this');
  });
});

describe('editSection', () => {
  const base = renderProjectFile(undefined, record, facts);

  it('adds bullets in order under the right heading, once', () => {
    let md = editSection(base, 'tasks', 'wire up barge-in').md;
    md = editSection(md, 'tasks', 'write the tests').md;
    expect(editSection(md, 'tasks', 'write the tests').changed).toBe(false);
    const tasks = md.split('## Open tasks')[1].split('## Notes')[0];
    expect(tasks.trim()).toBe('- wire up barge-in\n- write the tests');
  });

  it('removes matching bullets from that section only', () => {
    let md = editSection(base, 'tasks', 'Fix the login bug').md;
    md = editSection(md, 'notes', 'login uses OAuth').md;
    const out = editSection(md, 'tasks', 'login bug', 'remove');
    expect(out.changed).toBe(true);
    expect(out.md).not.toContain('Fix the login bug');
    expect(out.md).toContain('- login uses OAuth');
  });

  it('recreates a deleted section', () => {
    const md = editSection('# app\n', 'rules', 'use pnpm').md;
    expect(md).toContain('## Key rules\n- use pnpm');
  });
});

describe('buildProjectBlock', () => {
  it('hides the facts markers and names the project', () => {
    const out = buildProjectBlock(record, renderProjectFile(undefined, record, facts));
    expect(out).toContain('--- ACTIVE PROJECT: app ---');
    expect(out).toContain('Stack: TypeScript, React');
    expect(out).not.toContain('<!--');
  });
});
