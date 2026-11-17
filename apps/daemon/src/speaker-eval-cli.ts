/**
 * How well does the speaker model tell YOUR household apart, and at what threshold?
 * Run on labelled clips:
 *
 *   pnpm --filter @yuri/daemon speaker-eval <dir> [--enrol 3]
 *
 * <dir> holds one folder per person (folder name = person), each with 16 kHz mono
 * 16-bit WAVs of ≥ 2 s — e.g. clips from ~/.yuri/voice-clips (turn on
 * engagement.speakerId.saveClips) sorted by who really spoke. The model is fetched into
 * ~/.yuri/models like the app does. Local only; nothing is uploaded or written.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSpeakerIdentifier } from '@yuri/voice-engine';
import { equalErrorRate, identification, trialScores, type LabelledEmbedding } from './speaker-eval';

function readWavPcm16(file: string): Buffer | null {
  const buf = fs.readFileSync(file);
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') return null;
  let off = 12;
  let fmt: { channels: number; rate: number; bits: number } | null = null;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    if (id === 'fmt ') fmt = { channels: buf.readUInt16LE(off + 10), rate: buf.readUInt32LE(off + 12), bits: buf.readUInt16LE(off + 22) };
    if (id === 'data') {
      if (!fmt || fmt.channels !== 1 || fmt.rate !== 16000 || fmt.bits !== 16) return null;
      return buf.subarray(off + 8, off + 8 + size);
    }
    off += 8 + size + (size % 2);
  }
  return null;
}

function args(argv: string[]): { dir: string; enrol: number } {
  const get = (k: string) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
  const dir = argv.find((a, i) => !a.startsWith('--') && argv[i - 1] !== '--enrol') ?? '';
  return { dir, enrol: Number(get('--enrol') ?? 3) };
}

const pct = (n: number, d: number) => (d ? `${((100 * n) / d).toFixed(1)}%` : '—');

async function main(): Promise<void> {
  const { dir, enrol } = args(process.argv.slice(2));
  if (!dir || !fs.existsSync(dir)) {
    console.error('usage: speaker-eval <dir with one folder per person> [--enrol 3]');
    process.exit(2);
  }
  const clips: Array<{ person: string; clip: string; pcm: Buffer }> = [];
  for (const person of fs.readdirSync(dir).sort()) {
    const pdir = path.join(dir, person);
    if (!fs.statSync(pdir).isDirectory()) continue;
    for (const f of fs.readdirSync(pdir).sort()) {
      if (!f.toLowerCase().endsWith('.wav')) continue;
      const pcm = readWavPcm16(path.join(pdir, f));
      if (pcm) clips.push({ person, clip: f, pcm });
      else console.warn(`skip ${person}/${f}: not 16 kHz mono 16-bit`);
    }
  }
  const people = [...new Set(clips.map((c) => c.person))];
  console.log(`${clips.length} clips, ${people.length} people: ${people.join(', ')}\n`);

  {
    const id = createSpeakerIdentifier({ enabled: true, cacheDir: path.join(os.homedir(), '.yuri', 'models') });
    const model = id.modelId;
    if (!(await id.prefetch())) { console.log(`${model}: failed to load`); return; }
    const items: LabelledEmbedding[] = [];
    const t0 = Date.now();
    for (const c of clips) {
      const e = await id.embed(c.pcm);
      if (e) items.push({ person: c.person, clip: c.clip, embedding: e });
    }
    const ms = (Date.now() - t0) / Math.max(1, items.length);
    const { same, diff } = trialScores(items);
    const { eer, threshold } = equalErrorRate(same, diff);
    const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / (xs.length || 1);
    const ident = identification(items, threshold, enrol);
    console.log(`== ${model} (${items.length}/${clips.length} clips embedded, ${ms.toFixed(0)} ms each)`);
    console.log(`   same-person score  mean ${mean(same).toFixed(3)}  min ${Math.min(...same).toFixed(3)}`);
    console.log(`   other-person score mean ${mean(diff).toFixed(3)}  max ${Math.max(...diff).toFixed(3)}`);
    console.log(`   EER ${(eer * 100).toFixed(1)}% at threshold ${threshold.toFixed(3)}  ← a starting point for Settings → Voice match`);
    console.log(`   identify (enrol ${enrol}/person, ${ident.tests} tests): best guess right ${pct(ident.top1, ident.tests)}; ` +
      `Yuri would say right ${pct(ident.correct, ident.tests)}, unsure ${pct(ident.unsure, ident.tests)}, ` +
      `WRONG ${pct(ident.wrong, ident.tests)}, new voice ${pct(ident.newVoice, ident.tests)}\n`);
  }
}

void main();
