// apps/daemon/src/memory-graph/graph.ts
//
// Everything Yuri remembers as one graph for the dashboard: her, the projects,
// notes (hers and the user's), people, conversations and memories, joined by
// ownership, [[wikilinks]], what a conversation was about, and similarity.

import { cosineSim, localDayBounds, type MemoryEntry, type ProjectRecord, type VaultNoteRecord } from '@yuri/memory-engine';
import { makeLinkResolver } from '../vault/note-format';
import { dayLabel } from '../thread/day-label';

export type GraphNodeType = 'yuri' | 'project' | 'note' | 'user-note' | 'person' | 'conversation' | 'fact' | 'preference' | 'task' | 'skill' | 'tip';

export interface GraphNode { id: string; type: GraphNodeType; label: string; project?: string; weight: number; updatedAt?: number }
export interface GraphLink { source: string; target: string; kind: 'owns' | 'wikilink' | 'about' | 'similar' }

export interface HarnessSkillGraphItem { id: string; name: string; project?: string; updatedAt?: number }
export interface HarnessTipGraphItem { id: string; title: string; updatedAt?: number }

export interface GraphSources {
  projects: ProjectRecord[];
  notes: VaultNoteRecord[];
  links: Array<{ from: string; target: string }>;
  memories: MemoryEntry[];
  persons: Array<{ id: string; displayName: string | null; lastSeen: number }>;
  /** Compacted or migrated days with a non-empty summary (dialogue-less days have none and get no node). */
  days: Array<{ day: string; summary: string }>;
  /** Present when yesterday or today still has unarchived messages. */
  recent: { updatedAt: number } | null;
  recentDays: string[];
  dayProjects: Array<{ day: string; projectSlug: string }>;
  dayPersons: Array<{ day: string; personId: string }>;
  memoryVectors: Array<{ id: string; vec: Float32Array }>;
  noteVectors: Array<{ path: string; vec: Float32Array }>;
  includeWholeVault: boolean;
  now: number;
  maxNodes?: number;
  skills?: HarnessSkillGraphItem[];
  tips?: HarnessTipGraphItem[];
}

const RECENT_USER_NOTE_MS = 30 * 86_400_000;
const SIMILAR_MIN = 0.8;
const SIMILAR_K = 2;

export function noteNodeId(n: Pick<VaultNoteRecord, 'path' | 'owner'>): string {
  return n.owner === 'yuri' ? `note:${n.path}` : `vault:${n.path}`;
}

const clip = (s: string, n = 48) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export function buildMemoryGraph(s: GraphSources): { nodes: GraphNode[]; links: GraphLink[] } {
  const nodes = new Map<string, GraphNode>();
  const links: GraphLink[] = [];
  const add = (n: GraphNode) => { if (!nodes.has(n.id)) nodes.set(n.id, n); };
  const link = (source: string, target: string, kind: GraphLink['kind']) => { if (source !== target) links.push({ source, target, kind }); };

  add({ id: 'yuri', type: 'yuri', label: 'Yuri', weight: 1 });
  for (const p of s.projects) {
    add({ id: `project:${p.slug}`, type: 'project', label: p.name, project: p.slug, weight: 0, updatedAt: p.lastActiveAt });
    link('yuri', `project:${p.slug}`, 'owns');
  }

  if (s.skills) {
    for (const sk of s.skills) {
      const id = `skill:${sk.id}`;
      add({ id, type: 'skill', label: sk.name, project: sk.project, weight: 0, updatedAt: sk.updatedAt });
      link('yuri', id, 'owns');
      if (sk.project && nodes.has(`project:${sk.project}`)) {
        link(`project:${sk.project}`, id, 'owns');
      }
    }
  }

  if (s.tips) {
    for (const tip of s.tips) {
      const id = `tip:${tip.id}`;
      add({ id, type: 'tip', label: tip.title, weight: 0, updatedAt: tip.updatedAt });
      link('yuri', id, 'owns');
    }
  }

  // Wikilinks resolved over every note's path.
  const resolve = makeLinkResolver(s.notes.map((n) => n.path));
  const resolved: Array<{ from: string; to: string }> = [];
  for (const l of s.links) {
    const to = resolve(l.target, l.from);
    if (to) resolved.push({ from: l.from, to });
  }
  const yuriPaths = new Set(s.notes.filter((n) => n.owner === 'yuri').map((n) => n.path));
  const touchesYuri = new Set<string>();
  for (const r of resolved) {
    if (yuriPaths.has(r.from)) touchesYuri.add(r.to);
    if (yuriPaths.has(r.to)) touchesYuri.add(r.from);
  }

  const included = new Set<string>();
  for (const n of s.notes) {
    if (n.owner === 'user' && !s.includeWholeVault && !touchesYuri.has(n.path) && s.now - n.updatedAt > RECENT_USER_NOTE_MS) continue;
    included.add(n.path);
    const id = noteNodeId(n);
    add({ id, type: n.owner === 'yuri' ? 'note' : 'user-note', label: clip(n.title), project: n.projectSlug ?? undefined, weight: 0, updatedAt: n.updatedAt });
    if (n.owner === 'yuri') link(n.projectSlug && nodes.has(`project:${n.projectSlug}`) ? `project:${n.projectSlug}` : 'yuri', id, 'owns');
  }
  const byPath = new Map(s.notes.map((n) => [n.path, n]));
  for (const r of resolved) {
    if (included.has(r.from) && included.has(r.to)) link(noteNodeId(byPath.get(r.from)!), noteNodeId(byPath.get(r.to)!), 'wikilink');
  }

  for (const p of s.persons) {
    add({ id: `person:${p.id}`, type: 'person', label: p.displayName || 'Someone', weight: 0, updatedAt: p.lastSeen });
    link('yuri', `person:${p.id}`, 'owns');
  }
  // The summary lives in the side panel; the node itself is just the date. Days still in the
  // recent window fold into one "Recent" node so the graph does not grow a node per live day.
  const dayNodeId = new Map<string, string>();
  for (const d of s.days) {
    const id = `day:${d.day}`;
    dayNodeId.set(d.day, id);
    add({ id, type: 'conversation', label: dayLabel(d.day), weight: 0, updatedAt: localDayBounds(d.day).startMs });
  }
  if (s.recent) {
    add({ id: 'day:recent', type: 'conversation', label: 'Recent', weight: 0, updatedAt: s.recent.updatedAt });
    for (const d of s.recentDays) if (!dayNodeId.has(d)) dayNodeId.set(d, 'day:recent');
  }
  for (const dp of s.dayProjects) {
    const id = dayNodeId.get(dp.day);
    if (id && nodes.has(`project:${dp.projectSlug}`)) link(id, `project:${dp.projectSlug}`, 'about');
  }
  const seenPersonLinks = new Set<string>();
  for (const dp of s.dayPersons) {
    const id = dayNodeId.get(dp.day);
    const key = `${id}|${dp.personId}`;
    if (id && nodes.has(`person:${dp.personId}`) && !seenPersonLinks.has(key)) { seenPersonLinks.add(key); link(id, `person:${dp.personId}`, 'about'); }
  }

  for (const m of s.memories) {
    const type: GraphNodeType = m.type === 'preference' ? 'preference' : m.type === 'fact' ? 'fact' : 'task';
    add({ id: `mem:${m.id}`, type, label: clip(m.content), weight: 0, updatedAt: Date.parse(m.timestamp) || undefined });
    link('yuri', `mem:${m.id}`, 'owns');
  }

  // Similarity among memories and HER notes only (O(n²) over a whole vault is too slow).
  const vecs = [
    ...s.memoryVectors.map((v) => ({ id: `mem:${v.id}`, vec: v.vec })),
    ...s.noteVectors.filter((v) => yuriPaths.has(v.path)).map((v) => ({ id: `note:${v.path}`, vec: v.vec })),
  ].filter((v) => nodes.has(v.id));
  const seen = new Set<string>();
  for (const a of vecs) {
    const near = vecs.filter((b) => b.id !== a.id && b.vec.length === a.vec.length)
      .map((b) => ({ id: b.id, score: cosineSim(a.vec, b.vec) }))
      .filter((b) => b.score >= SIMILAR_MIN).sort((x, y) => y.score - x.score).slice(0, SIMILAR_K);
    for (const b of near) {
      const key = [a.id, b.id].sort().join('|');
      if (!seen.has(key)) { seen.add(key); link(a.id, b.id, 'similar'); }
    }
  }

  // Weight: degree plus recency; drives node size and what survives the cap.
  const degree = new Map<string, number>();
  for (const l of links) for (const id of [l.source, l.target]) degree.set(id, (degree.get(id) ?? 0) + 1);
  for (const n of nodes.values()) {
    const recency = n.updatedAt ? Math.max(0, 1 - (s.now - n.updatedAt) / (90 * 86_400_000)) : 0;
    n.weight = n.type === 'yuri' ? 100 : (degree.get(n.id) ?? 0) + recency * 2 + (n.type === 'project' ? 10 : 0);
  }

  let out = [...nodes.values()];
  const max = s.maxNodes ?? 3000;
  if (out.length > max) {
    const rank = (n: GraphNode) => (n.type === 'yuri' ? 1e9 : n.type === 'user-note' ? n.weight : n.weight + 1e6);
    out = out.sort((a, b) => rank(b) - rank(a)).slice(0, max);
  }
  const keep = new Set(out.map((n) => n.id));
  return { nodes: out, links: links.filter((l) => keep.has(l.source) && keep.has(l.target)) };
}
