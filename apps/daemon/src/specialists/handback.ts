import { redactGrants } from '../job-progress';

const HARNESS_TAG = /<\/?(?:system-reminder|task-notification|function_calls|invoke)(?=[\s/>])/gi;
const INSTRUCTION = /^(\s*)ignore (?:all |any )?(?:previous|prior) instructions\b/gim;

export function reviewHandback(text: string): { text: string; flagged: boolean } {
  let reviewed = text.replace(HARNESS_TAG, (tag) => `<\\${tag.slice(1)}`);
  reviewed = reviewed.replace(INSTRUCTION, (line) => line.replace(/^(\s*)/, '$1[quoted] '));
  reviewed = redactGrants(reviewed);
  return { text: reviewed, flagged: reviewed !== text };
}
