import { describe, it, expect } from 'vitest';
import { parseNote } from '../vault/note-format';
import { hubRel, noteRel, noteSkeleton, slugifyTopic } from './project-notes';

describe('project-notes layout', () => {
  it('places hub, fixed notes, the log and topics', () => {
    expect(hubRel('app-1')).toBe('projects/app-1/app-1.md');
    expect(noteRel('app-1', 'conventions')).toBe('projects/app-1/conventions.md');
    expect(noteRel('app-1', 'log')).toBe('projects/app-1/log.md');
    expect(noteRel('app-1', 'Auth Flow!')).toBe('projects/app-1/topics/auth-flow.md');
    expect(slugifyTopic('  ')).toBe('note');
  });
  it('writes an Obsidian-native skeleton', () => {
    const n = parseNote(noteSkeleton('Conventions', 'app-1', 'conventions'), 'x');
    expect(n.frontmatter).toMatchObject({ title: 'Conventions', project: 'app-1', kind: 'conventions', tags: ['yuri/project', 'yuri/conventions'] });
    expect(n.body).toContain('[[app-1]]');
  });
});
