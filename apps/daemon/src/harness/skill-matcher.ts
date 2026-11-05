// apps/daemon/src/harness/skill-matcher.ts
//
// Deterministic skill matcher for Yuri's harness layer (H5).
// Matches skills against task class, keywords, and workspace context without model calls.
// Pure, reproducible, tie-broken by name.

import type { TaskClass } from './task-classifier';
import type { Skill } from './skills';

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Matches available skills against a task description and task class.
 * Returns up to maxSkills, ordered by match strength.
 */
export function matchSkills(
  task: string,
  taskClass?: TaskClass,
  skills: Skill[] = [],
  maxSkills = 2,
): Skill[] {
  if (!skills.length || !task.trim()) return [];

  const taskText = task.toLowerCase();
  const scored: Array<{ skill: Skill; score: number }> = [];

  for (const skill of skills) {
    let score = 0;

    // 1. Task class alignment
    if (taskClass && skill.taskClasses.includes(taskClass)) {
      score += 5;
    }

    // 2. Keyword occurrences in task text
    for (const kw of skill.keywords) {
      if (!kw.trim()) continue;
      const re = new RegExp(`\\b${escapeRegex(kw.toLowerCase())}\\b`, 'i');
      if (re.test(taskText)) {
        score += 2;
      }
    }

    if (score > 0) {
      scored.push({ skill, score });
    }
  }

  // Sort descending by score, tie-break ascending by skill name
  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.skill.name.localeCompare(b.skill.name);
  });

  return scored.slice(0, maxSkills).map((s) => s.skill);
}
