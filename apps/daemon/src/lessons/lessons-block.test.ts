import { describe, expect, it } from 'vitest';
import { lessonsBlock } from './lessons-block';

const l = (text: string, over: { source?: 'spoken' | 'ui' | 'implicit'; helpful?: number; not_helpful?: number } = {}) =>
  ({ text, source: over.source ?? 'spoken', helpful: over.helpful ?? 0, not_helpful: over.not_helpful ?? 0 });

describe('lessonsBlock', () => {
  it('lists corrections as bullets, best first as given, with their evidence count', () => {
    const block = lessonsBlock([l('Deploy with pnpm, not npm.', { helpful: 3 }), l('Read only the first line of a long diff aloud.')], 1_200);
    expect(block).toContain("## What I've learned — corrected approaches");
    expect(block).toContain('- Deploy with pnpm, not npm. (helpful ×3)');
    expect(block).toContain('- Read only the first line of a long diff aloud.');
    expect(block.indexOf('pnpm')).toBeLessThan(block.indexOf('first line'));
  });

  it('is framed as notes, not orders, and never carries the suggestion bookkeeping lessons', () => {
    const block = lessonsBlock([l('Use tabs.'), l('Offering help when an agent keeps failing', { source: 'implicit' })], 1_200);
    expect(block).toMatch(/notes from feedback/i);
    expect(block).not.toContain('Offering help');
  });

  it('drops the lowest-ranked lessons (the tail) to fit the budget', () => {
    const many = Array.from({ length: 30 }, (_, i) => l(`lesson ${i} ${'x'.repeat(50)}`));
    const block = lessonsBlock(many, 400);
    expect(block.length).toBeLessThanOrEqual(400);
    expect(block).toContain('lesson 0 ');
    expect(block).not.toContain('lesson 29 ');
  });

  it('is empty with nothing to say', () => {
    expect(lessonsBlock([], 1_200)).toBe('');
    expect(lessonsBlock([l('x', { source: 'implicit' })], 1_200)).toBe('');
  });
});
