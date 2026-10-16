// apps/daemon/src/projects/project-notes.ts
//
// The vault layout for one code project (paths relative to Yuri's writeRoot):
//   projects/<slug>/<slug>.md   hub — facts, overview, rules, tasks, links to the notes
//   projects/<slug>/{architecture,conventions,decisions,gotchas,log}.md
//   projects/<slug>/topics/<name>.md
// Links are written as basenames: Obsidian and resolveLinkTarget both prefer the
// note in the same folder, so [[architecture]] means this project's.

import { renderNote } from '../vault/note-format';

export const PROJECT_NOTES = ['architecture', 'conventions', 'decisions', 'gotchas'] as const;
export type ProjectNoteName = (typeof PROJECT_NOTES)[number];
export const HUB_SECTIONS = ['overview', 'rules', 'tasks', 'notes'] as const;

export const NOTE_TITLES: Record<ProjectNoteName | 'log', string> = {
  architecture: 'Architecture', conventions: 'Conventions', decisions: 'Decisions', gotchas: 'Gotchas', log: 'Work log',
};

export function slugifyTopic(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'note';
}

export function hubRel(slug: string): string {
  return `projects/${slug}/${slug}.md`;
}

export function noteRel(slug: string, note: string): string {
  const n = note.trim().toLowerCase();
  if ((PROJECT_NOTES as readonly string[]).includes(n) || n === 'log') return `projects/${slug}/${n}.md`;
  return `projects/${slug}/topics/${slugifyTopic(note)}.md`;
}

export function noteSkeleton(title: string, slug: string, kind: string): string {
  return renderNote(
    { title, tags: ['yuri/project', `yuri/${kind}`], project: slug, kind, updated: new Date().toISOString() },
    `# ${title}\n\nPart of [[${slug}]].\n\n`,
  );
}
