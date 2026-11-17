import fs from 'node:fs';
import path from 'node:path';

/**
 * Opt-in (`engagement.speakerId.saveClips`) local copies of the clips speaker ID ran on,
 * so the user can sort a few into one folder per person and measure which model tells
 * their household apart (scripts/speaker-eval.ts). Off by default; never uploaded;
 * the folder is 0700, files 0600, and days older than CLIP_KEEP_DAYS are deleted.
 */

export const CLIP_KEEP_DAYS = 14;
export const CLIP_DAILY_CAP = 400;

/** `ritu`, `someone` — filename-safe, so a person's name can't escape the folder. */
export function clipSlug(name: string | null): string {
  const s = (name ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24);
  return s || 'unknown';
}

const pad = (n: number) => String(n).padStart(2, '0');

/** `<root>/2026-11-17/093512-match-ritu.wav` (local time). */
export function clipPath(root: string, at: Date, decision: string, guess: string | null): { dir: string; file: string } {
  const day = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
  const time = `${pad(at.getHours())}${pad(at.getMinutes())}${pad(at.getSeconds())}`;
  const dir = path.join(root, day);
  return { dir, file: path.join(dir, `${time}-${clipSlug(decision)}-${clipSlug(guess)}.wav`) };
}

/** Day folders past the keep window. Folder names that aren't days are left alone. */
export function staleClipDays(days: string[], now: Date, keepDays = CLIP_KEEP_DAYS): string[] {
  const cutoff = new Date(now.getFullYear(), now.getMonth(), now.getDate() - keepDays).getTime();
  return days.filter((d) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
    return !!m && new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime() < cutoff;
  });
}

/** Write one WAV (already encoded); prunes old days first. Best effort — never throws. */
export function saveClip(root: string, wav: Buffer, at: Date, decision: string, guess: string | null): string | null {
  try {
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    for (const d of staleClipDays(fs.readdirSync(root), at)) fs.rmSync(path.join(root, d), { recursive: true, force: true });
    const { dir, file } = clipPath(root, at, decision, guess);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (fs.readdirSync(dir).length >= CLIP_DAILY_CAP) return null;
    let target = file;
    for (let i = 2; fs.existsSync(target); i++) target = file.replace(/\.wav$/, `-${i}.wav`);
    fs.writeFileSync(target, wav, { mode: 0o600 });
    return target;
  } catch (err) {
    console.error('[YURI:daemon] Failed to save voice clip:', err);
    return null;
  }
}
