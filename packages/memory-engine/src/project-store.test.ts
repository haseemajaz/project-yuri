import { describe, it, expect, beforeEach } from 'vitest';
import { openDb } from './db';
import { ProjectStore, projectSlug } from './project-store';

let store: ProjectStore;
beforeEach(() => { store = new ProjectStore(openDb(':memory:')); });

describe('projectSlug', () => {
  it('is file-safe, stable, and tells same-named folders apart', () => {
    expect(projectSlug('/Users/a/Projects/My App')).toMatch(/^my-app-[0-9a-f]{6}$/);
    expect(projectSlug('/Users/a/Projects/My App')).toBe(projectSlug('/Users/a/Projects/My App/'));
    expect(projectSlug('/x/api')).not.toBe(projectSlug('/y/api'));
  });
});

describe('ProjectStore', () => {
  it('creates on first touch and refreshes on the next', () => {
    const a = store.touch('/p/yuri', undefined, 100);
    expect(a.name).toBe('yuri');
    store.touch('/p/yuri', 'Yuri', 200);
    expect(store.get(a.slug)).toEqual({ slug: a.slug, rootPath: '/p/yuri', name: 'Yuri', lastActiveAt: 200 });
    expect(store.list()).toHaveLength(1);
  });

  it('finds the deepest project containing a path, and nothing outside', () => {
    store.touch('/p/mono', undefined, 1);
    store.touch('/p/mono/apps/web', undefined, 2);
    expect(store.findByPath('/p/mono/apps/web/src/a.ts')?.rootPath).toBe('/p/mono/apps/web');
    expect(store.findByPath('/p/mono/packages/x')?.rootPath).toBe('/p/mono');
    expect(store.findByPath('/p/monolith')).toBeUndefined();
  });

  it('reports the most recent project only within the window', () => {
    store.touch('/p/old', undefined, 1_000);
    store.touch('/p/new', undefined, 5_000);
    expect(store.mostRecent(10_000, 6_000)?.rootPath).toBe('/p/new');
    expect(store.mostRecent(500, 6_000)).toBeUndefined();
  });

  it('records bootstrap attempts', () => {
    const a = store.touch('/p/x', undefined, 1);
    expect(store.get(a.slug)?.bootstrapAttemptedAt).toBeUndefined();
    store.markBootstrapAttempt(a.slug, 500);
    expect(store.get(a.slug)?.bootstrapAttemptedAt).toBe(500);
  });
});
