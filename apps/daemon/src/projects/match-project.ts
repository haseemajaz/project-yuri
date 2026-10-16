import type { ProjectRecord } from '@yuri/memory-engine';

const words = (s: string) => s.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w && !['the', 'project', 'repo', 'my', 'on'].includes(w));

/** The project the user means by a spoken name: exact name/slug, else the most recent
 *  project whose name contains every meaningful word they said. */
export function matchProject(query: string, projects: ProjectRecord[]): ProjectRecord | undefined {
  const q = query.trim().toLowerCase();
  const flat = q.replace(/[^a-z0-9]+/g, '-');
  const exact = projects.find((p) => p.name.toLowerCase() === q || p.name.toLowerCase().replace(/[^a-z0-9]+/g, '-') === flat || p.slug === q);
  if (exact) return exact;
  const want = words(query);
  if (!want.length) return undefined;
  return projects
    .filter((p) => { const have = words(p.name); return want.every((w) => have.some((h) => h.includes(w))); })
    .sort((a, b) => b.lastActiveAt - a.lastActiveAt)[0];
}
