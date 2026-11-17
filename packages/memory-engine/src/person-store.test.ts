import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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

  describe('multi-exemplar matching', () => {
    // Regression: with a single running-average centroid, a speaker whose utterances
    // varied acoustically stopped matching themselves (measured self-similarity ~0.66
    // against a 0.75 threshold) and got re-enrolled as a stranger every session.
    it('matches a returning voice via its BEST exemplar, not an averaged centroid', () => {
      const first = store.identify(v(1, 0, 0), 0.75).person;
      // A later, quite different utterance from the same person, enrolled explicitly.
      store.addVoiceprint(first.id, v(0, 1, 0));

      // A voice close to the SECOND exemplar: averaging would land ~0.7 and miss;
      // best-of-N matches it outright.
      const again = store.identify(v(0.05, 0.99, 0), 0.75);
      expect(again.isNew).toBe(false);
      expect(again.person.id).toBe(first.id);
      expect(again.confidence).toBeGreaterThan(0.9);
    });

    it('enrols a new person’s first utterance as an exemplar', () => {
      const { person } = store.identify(v(1, 0, 0), 0.62);
      expect(store.getVoiceprints(person.id).length).toBe(1);
    });

    it('caps exemplars per person, keeping the newest', () => {
      const { person } = store.identify(v(1, 0, 0), 0.62);
      for (let i = 0; i < 20; i++) store.addVoiceprint(person.id, v(1, i / 20, 0));
      expect(store.getVoiceprints(person.id).length).toBeLessThanOrEqual(12);
    });

    it('still matches legacy rows that only have a centroid', () => {
      const legacy = store.create({ displayName: 'Old', embedding: v(1, 0, 0) });
      expect(store.getVoiceprints(legacy.id).length).toBe(0); // no exemplars
      const hit = store.identify(v(1, 0, 0), 0.62);
      expect(hit.person.id).toBe(legacy.id);
    });
  });

  describe('rank', () => {
    it('scores every person by their best exemplar, highest first, without writing', () => {
      const a = store.create({ displayName: 'A', embedding: v(1, 0, 0) });
      store.addVoiceprint(a.id, v(1, 0, 0));
      const b = store.create({ displayName: 'B', embedding: v(0, 1, 0) });
      store.addVoiceprint(b.id, v(0, 1, 0));
      store.addVoiceprint(b.id, v(0.6, 0.8, 0));

      const ranked = store.rank(v(0.6, 0.8, 0));
      expect(ranked.map((r) => r.person.displayName)).toEqual(['B', 'A']);
      expect(ranked[0].score).toBeCloseTo(1);
      expect(ranked[1].score).toBeCloseTo(0.6);
      expect(store.list().length).toBe(2);
    });

    it('skips exemplars from a model with another dimension', () => {
      const a = store.create({ embedding: v(1, 0, 0) });
      store.addVoiceprint(a.id, v(1, 0, 0));
      expect(store.rank(v(1, 0))).toEqual([]);
    });
  });

  describe('speaker models', () => {
    it('never compares voiceprints from different models, even of the same size', () => {
      const p = store.create({ displayName: 'A' });
      store.addVoiceprint(p.id, v(1, 0, 0), 'wavlm');
      expect(store.rank(v(1, 0, 0), 'resnet34')).toEqual([]);
      store.addVoiceprint(p.id, v(0, 1, 0), 'resnet34');
      const [hit] = store.rank(v(0, 1, 0), 'resnet34');
      expect(hit.score).toBeCloseTo(1);
      expect(store.rank(v(0, 1, 0))[0].score).toBeCloseTo(0);
    });

    it('caps exemplars per model, so one model never evicts the other', () => {
      const p = store.create({});
      store.addVoiceprint(p.id, v(1, 0, 0), 'wavlm');
      for (let i = 0; i < 20; i++) store.addVoiceprint(p.id, v(1, i / 20, 0), 'resnet34');
      expect(store.voiceprintCounts(p.id)).toEqual({ wavlm: 1, resnet34: 12 });
    });

    it('reads untagged rows as the legacy model', () => {
      const p = store.create({});
      store.addVoiceprint(p.id, v(1, 0, 0));
      db.prepare('UPDATE person_voiceprints SET model = NULL').run();
      expect(store.rank(v(1, 0, 0), 'wavlm')[0].person.id).toBe(p.id);
    });
  });

  it('deleteVoiceprint takes back one exemplar', () => {
    const p = store.create({ embedding: v(1, 0, 0) });
    store.addVoiceprint(p.id, v(1, 0, 0));
    const id = store.addVoiceprint(p.id, v(0, 1, 0))!;
    store.deleteVoiceprint(id);
    expect(store.getVoiceprints(p.id).length).toBe(1);
  });

  it('findByName ignores case and edge spaces', () => {
    const p = store.create({ displayName: 'Ritu' });
    expect(store.findByName('  ritu ')?.id).toBe(p.id);
    expect(store.findByName('Rusha')).toBeNull();
    expect(store.findByName('  ')).toBeNull();
  });

  describe('mergeInto', () => {
    it('folds duplicates into one person, moving their exemplars', () => {
      const keep = store.create({ displayName: 'Ankur', embedding: v(1, 0, 0) });
      store.addVoiceprint(keep.id, v(1, 0, 0));
      const dupe = store.create({ displayName: 'Ankur', embedding: v(0, 1, 0) });
      store.addVoiceprint(dupe.id, v(0, 1, 0));

      const moved = store.mergeInto(keep.id, [dupe.id]);
      expect(moved).toBe(1);
      expect(store.get(dupe.id)).toBeNull();
      expect(store.getVoiceprints(keep.id).length).toBe(2); // inherited the dupe's print
    });

    // Re-attaching a new ResNet34 voice to a named person full of old WavLM prints.
    it('trims to the cap per model, keeping the merged-in model\'s prints', () => {
      const keep = store.create({ displayName: 'Ankur' });
      for (let i = 0; i < 12; i++) store.addVoiceprint(keep.id, v(1, i / 12, 0), 'wavlm');
      const anon = store.create({});
      store.addVoiceprint(anon.id, v(0, 1, 0), 'resnet34');
      store.mergeInto(keep.id, [anon.id]);
      expect(store.voiceprintCounts(keep.id)).toEqual({ wavlm: 12, resnet34: 1 });
      expect(store.rank(v(0, 1, 0), 'resnet34')[0].person.id).toBe(keep.id);
    });

    it('never deletes the person being kept', () => {
      const keep = store.create({ displayName: 'Ankur' });
      store.mergeInto(keep.id, [keep.id]);
      expect(store.get(keep.id)).not.toBeNull();
    });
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

describe('PersonStore owner', () => {
  it('keeps at most one owner', () => {
    const store = new PersonStore(openDb(':memory:'));
    const a = store.create({ displayName: 'A' });
    const b = store.create({ displayName: 'B' });
    expect(store.getOwner()).toBeNull();
    expect(a.isOwner).toBe(false);
    store.setOwner(a.id);
    expect(store.getOwner()?.id).toBe(a.id);
    store.setOwner(b.id);
    expect(store.getOwner()?.id).toBe(b.id);
    expect(store.get(a.id)?.isOwner).toBe(false);
    store.setOwner(null);
    expect(store.getOwner()).toBeNull();
  });

  it('migrates a database created without the column', async () => {
    const Database = (await import('better-sqlite3')).default;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yuri-owner-'));
    const file = path.join(dir, 'old.db');
    const raw = new Database(file);
    raw.exec(`CREATE TABLE persons (id TEXT PRIMARY KEY, display_name TEXT, voice_vector BLOB, dims INTEGER,
      utterances INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, last_seen INTEGER NOT NULL, summary TEXT);
      INSERT INTO persons (id, created_at, last_seen) VALUES ('old', 1, 1);`);
    raw.close();
    const store = new PersonStore(openDb(file));
    expect(store.get('old')?.isOwner).toBe(false);
    store.setOwner('old');
    expect(store.getOwner()?.id).toBe('old');
  });
});
