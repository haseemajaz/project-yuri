// They bound the CONVERSATION SO FAR prompt block (summaries + raw tail); constants, not settings.
export const SUMMARY_BUDGET_CHARS = 8_000;
export const RAW_BUDGET_CHARS = 40_000;
/** Bounds the "Around you" block (awareness/context-block.ts) in the voice prompt and think briefs. */
export const AWARENESS_BLOCK_CHARS = 1_500;
/** Bounds the "What I've learned" block (lessons/lessons-block.ts) in the voice prompt and briefs. */
export const LESSONS_BLOCK_CHARS = 1_200;
