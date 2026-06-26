import { describe, it, expect, beforeEach } from 'vitest';
import { openDb, type DB } from './db';
import { PersonStore } from './person-store';

function v(...nums: number[]): Float32Array {
  return new Float32Array(nums);
}

describe('PersonStore', () => {
  let db: DB;
  let store: PersonStore;

  beforeEach(() => {
    db = openDb(':memory:');
    store = new PersonStore(db);
  });

  it('creates a name-only person when no embedding is given', () => {
    const { person, isNew, confidence } = store.identify(null, 0.75);
    expect(isNew).toBe(true);
    expect(confidence).toBe(0);
    expect(person.voiceVector).toBeNull();
    expect(store.get(person.id)).not.toBeNull();
  });

  it('re-identifies a returning voice above the threshold', () => {
    const first = store.identify(v(1, 0, 0), 0.75);
    expect(first.isNew).toBe(true);

    // A near-identical voiceprint should match the same person.
    const again = store.identify(v(0.98, 0.05, 0), 0.75);
    expect(again.isNew).toBe(false);
    expect(again.person.id).toBe(first.person.id);
    expect(again.confidence).toBeGreaterThan(0.75);
  });

  it('treats a distinct voice as a new person', () => {
    const a = store.identify(v(1, 0, 0), 0.75);
    const b = store.identify(v(0, 1, 0), 0.75);
    expect(b.isNew).toBe(true);
    expect(b.person.id).not.toBe(a.person.id);
    expect(store.list().length).toBe(2);
  });

  it('binds a name to a voiceprint and recalls it on return', () => {
    const { person } = store.identify(v(1, 0, 0), 0.75);
    store.setName(person.id, 'Ankur');
    const again = store.identify(v(1, 0, 0), 0.75);
    expect(again.person.displayName).toBe('Ankur');
  });

  it('updateCentroid sharpens the voiceprint and keeps it unit-length', () => {
    const { person } = store.identify(v(1, 0, 0), 0.75);
    store.updateCentroid(person.id, v(0, 1, 0));
    const updated = store.get(person.id)!;
    expect(updated.utterances).toBe(2);
    const norm = Math.sqrt(
      Array.from(updated.voiceVector!).reduce((s, x) => s + x * x, 0),
    );
    expect(norm).toBeCloseTo(1);
  });

  it('setSummary and touchLastSeen persist', () => {
    const { person } = store.identify(v(1, 0, 0), 0.75);
    store.setSummary(person.id, 'Prefers terse answers.');
    const before = store.get(person.id)!.lastSeen;
    store.touchLastSeen(person.id);
    const after = store.get(person.id)!;
    expect(after.summary).toBe('Prefers terse answers.');
    expect(after.lastSeen).toBeGreaterThanOrEqual(before);
  });
});
