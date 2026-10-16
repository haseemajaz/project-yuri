// apps/daemon/src/tasks/watch-probes.ts
//
// The two things people most often ask her to watch: "tell me when the deploy is
// up" (a URL's status) and "tell me when CI finishes" (the latest GitHub Actions
// run). Typed actions rather than shell one-liners: no curl/gh pipeline for the
// model to get subtly wrong, and `exitZero` means exactly "the thing happened",
// which is what an `until` task stops on.

import { execFile } from 'child_process';
import { expandedPath } from '../system-path';

export interface ProbeResult { text: string; exitZero: boolean }

const PROBE_TIMEOUT_MS = 15_000;

/** One HTTP check. exitZero when the status is the expected one. */
export async function probeHttp(url: string, expectStatus = 200): Promise<ProbeResult> {
  let parsed: URL;
  try { parsed = new URL(url); } catch { return { text: `Not a valid URL: ${url}`, exitZero: false }; }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { text: `Only http(s) URLs can be watched, not ${parsed.protocol}`, exitZero: false };
  }
  try {
    // HEAD is not enough: plenty of servers answer it differently from GET.
    const res = await fetch(parsed, { method: 'GET', redirect: 'follow', signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
    res.body?.cancel().catch(() => {});
    return { text: `${parsed.host} answered HTTP ${res.status}${res.status === expectStatus ? '' : ` (waiting for ${expectStatus})`}`, exitZero: res.status === expectStatus };
  } catch (err: any) {
    const why = err?.name === 'TimeoutError' ? 'timed out' : (err?.cause?.code ?? err?.message ?? 'unreachable');
    return { text: `${parsed.host} is not answering (${why})`, exitZero: false };
  }
}

function run(cmd: string, args: string[], cwd: string): Promise<{ ok: boolean; out: string }> {
  return new Promise((resolve) => {
    execFile(cmd, args, { cwd, timeout: PROBE_TIMEOUT_MS, env: { ...process.env, PATH: expandedPath() } }, (err, stdout, stderr) => {
      resolve({ ok: !err, out: err ? (stderr || err.message).trim() : stdout.trim() });
    });
  });
}

/** `gh run list --json` → one spoken-ready line. Pure, for tests. */
export function describeCiRun(json: string, branch: string): ProbeResult {
  let runs: Array<{ status?: string; conclusion?: string; name?: string; displayTitle?: string }>;
  try { runs = JSON.parse(json); } catch { return { text: `Could not read the CI status for ${branch}.`, exitZero: false }; }
  const r = runs[0];
  if (!r) return { text: `No CI runs on ${branch} yet.`, exitZero: false };
  const name = r.name || r.displayTitle || 'CI';
  if (r.status !== 'completed') return { text: `"${name}" on ${branch} is ${String(r.status ?? 'pending').replace(/_/g, ' ')}.`, exitZero: false };
  return { text: `"${name}" on ${branch} finished: ${r.conclusion ?? 'unknown'}.`, exitZero: true };
}

/**
 * The latest GitHub Actions run for a branch. exitZero once it has COMPLETED —
 * pass or fail — since "tell me when the build is done" wants to hear a failure
 * too; the text says which.
 */
export async function probeCi(repoPath: string, branch?: string): Promise<ProbeResult> {
  let b = branch?.trim();
  if (!b) {
    const head = await run('git', ['rev-parse', '--abbrev-ref', 'HEAD'], repoPath);
    if (!head.ok) return { text: `${repoPath} is not a git repository.`, exitZero: false };
    b = head.out;
  }
  const res = await run('gh', ['run', 'list', '--branch', b, '--limit', '1', '--json', 'status,conclusion,name,displayTitle'], repoPath);
  if (!res.ok) return { text: `Could not ask GitHub about ${b}: ${res.out.split('\n')[0]}`, exitZero: false };
  return describeCiRun(res.out, b);
}
