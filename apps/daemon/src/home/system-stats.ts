/**
 * The Home "This Mac" card: CPU, memory, disk, battery and the busiest processes of the machine the
 * daemon runs on. Local reads only (os, statfs and a few macOS tools), no model call.
 *
 * Why not os.freemem(): on macOS it counts only truly free pages, so a healthy Mac reads ~99% used.
 * Memory "used" here is what Activity Monitor shows: app (anonymous − purgeable) + wired + compressed,
 * from `vm_stat`. Pressure is `kern.memorystatus_vm_pressure_level` (1 normal, 2 warn, 4 critical).
 * Disk is the APFS Data volume; its container is shared, so used = total − available.
 * Heat is not here: raw temperatures need root on Apple silicon, so the renderer asks Electron's
 * powerMonitor for the OS thermal state. `pmset -g therm` only adds a CPU speed limit when throttled.
 */
import os from 'node:os'
import { statfs } from 'node:fs/promises'
import { execFile } from 'node:child_process'

export interface SystemStats {
  at: number
  host: string
  chip: string
  cores: number
  cpu: { pct: number | null; load1: number }
  mem: { usedBytes: number; totalBytes: number; pressure: 'normal' | 'warn' | 'critical' | null; swapUsedBytes: number | null }
  disk: { usedBytes: number; totalBytes: number } | null
  battery: { pct: number; charging: boolean; source: 'ac' | 'battery'; remaining: string | null; cycles: number | null } | null
  /** % of full CPU speed allowed; null when the OS reports no throttling. */
  speedLimit: number | null
  uptimeSec: number
  top: { name: string; cpu: number; memBytes: number }[]
}

export type Run = (cmd: string, args: string[]) => Promise<string>

const run: Run = (cmd, args) =>
  new Promise((resolve) => {
    execFile(cmd, args, { timeout: 3000, maxBuffer: 1 << 20 }, (err, stdout) => resolve(err ? '' : String(stdout)))
  })

// ---------- pure parsers (tested) ----------

export function parseVmStat(text: string): { usedBytes: number } | null {
  const page = Number(/page size of (\d+) bytes/.exec(text)?.[1])
  if (!page) return null
  const n = (label: string) => Number(new RegExp(`^${label}:\\s+(\\d+)`, 'm').exec(text)?.[1] ?? NaN)
  const anon = n('Anonymous pages')
  const purgeable = n('Pages purgeable')
  const wired = n('Pages wired down')
  const compressed = n('Pages occupied by compressor')
  if ([anon, wired, compressed].some((v) => Number.isNaN(v))) return null
  return { usedBytes: (anon - (Number.isNaN(purgeable) ? 0 : purgeable) + wired + compressed) * page }
}

export function parsePressure(text: string): SystemStats['mem']['pressure'] {
  const v = Number(text.trim())
  if (v === 1) return 'normal'
  if (v === 2) return 'warn'
  if (v === 4) return 'critical'
  return null
}

const UNIT: Record<string, number> = { K: 1024, M: 1024 ** 2, G: 1024 ** 3 }

export function parseSwap(text: string): number | null {
  const m = /used = ([\d.]+)([KMG])/.exec(text)
  return m ? Math.round(Number(m[1]) * UNIT[m[2]]) : null
}

export function parseBattery(batt: string, ioreg: string): SystemStats['battery'] {
  const m = /(\d+)%;\s*([^;]+);\s*(\S+)?/.exec(batt)
  if (!m) return null
  const state = m[2].trim()
  const rem = m[3] && /^\d+:\d+$/.test(m[3]) && m[3] !== '0:00' ? m[3] : null
  const cycles = /"CycleCount" = (\d+)/.exec(ioreg)?.[1]
  return {
    pct: Number(m[1]),
    charging: state === 'charging',
    source: /AC Power/.test(batt) ? 'ac' : 'battery',
    remaining: rem,
    cycles: cycles ? Number(cycles) : null,
  }
}

export function parseSpeedLimit(text: string): number | null {
  const v = /CPU_Speed_Limit\s*=\s*(\d+)/.exec(text)?.[1]
  if (v === undefined) return null
  const n = Number(v)
  return n < 100 ? n : null
}

/** `ps -Aceo pcpu=,rss=,comm= -r` (already sorted by CPU); rss is in KB. */
export function parseTop(text: string, limit = 3): SystemStats['top'] {
  const out: SystemStats['top'] = []
  for (const line of text.split('\n')) {
    const m = /^\s*([\d.]+)\s+(\d+)\s+(.+?)\s*$/.exec(line)
    if (!m) continue
    out.push({ cpu: Number(m[1]), memBytes: Number(m[2]) * 1024, name: m[3] })
    if (out.length >= limit) break
  }
  return out
}

export type CpuTimes = { idle: number; total: number }

export function cpuTimes(cpus: os.CpuInfo[]): CpuTimes {
  let idle = 0
  let total = 0
  for (const c of cpus) {
    const t = c.times
    idle += t.idle
    total += t.user + t.nice + t.sys + t.idle + t.irq
  }
  return { idle, total }
}

export function cpuPct(prev: CpuTimes, next: CpuTimes): number | null {
  const dt = next.total - prev.total
  if (dt <= 0) return null
  return Math.max(0, Math.min(100, (1 - (next.idle - prev.idle) / dt) * 100))
}

// ---------- sampler ----------

/** Battery and throttle change slowly; read them at most this often. */
const SLOW_MS = 30_000
/** Two windows polling together share one sample (and one CPU delta). */
const FRESH_MS = 1_500

export class SystemStatsSampler {
  private prevCpu: CpuTimes | null = null
  private last: SystemStats | null = null
  private inflight: Promise<SystemStats> | null = null
  private slowAt = 0
  private slow: Pick<SystemStats, 'battery' | 'speedLimit'> = { battery: null, speedLimit: null }
  private chip = ''
  private host = ''

  constructor(private readonly exec: Run = run, private readonly now: () => number = Date.now) {}

  sample(): Promise<SystemStats> {
    if (this.last && this.now() - this.last.at < FRESH_MS) return Promise.resolve(this.last)
    this.inflight ??= this.read().finally(() => { this.inflight = null })
    return this.inflight
  }

  private async read(): Promise<SystemStats> {
    const mac = process.platform === 'darwin'
    const cpus = os.cpus()
    const times = cpuTimes(cpus)
    const pct = this.prevCpu ? cpuPct(this.prevCpu, times) : null
    this.prevCpu = times
    if (!this.chip) {
      const brand = mac ? (await this.exec('sysctl', ['-n', 'machdep.cpu.brand_string'])).trim() : ''
      this.chip = brand || cpus[0]?.model?.trim() || 'CPU'
      // os.hostname() is often a DHCP address on macOS; the Computer Name is what the user set.
      const name = mac ? (await this.exec('scutil', ['--get', 'ComputerName'])).trim() : ''
      this.host = name || os.hostname().replace(/\.local$/, '')
    }

    const [vm, pressure, swap, top, disk] = await Promise.all([
      mac ? this.exec('vm_stat', []) : Promise.resolve(''),
      mac ? this.exec('sysctl', ['-n', 'kern.memorystatus_vm_pressure_level']) : Promise.resolve(''),
      mac ? this.exec('sysctl', ['-n', 'vm.swapusage']) : Promise.resolve(''),
      this.exec('ps', ['-Aceo', 'pcpu=,rss=,comm=', '-r']),
      readDisk(mac),
    ])

    if (mac && this.now() - this.slowAt > SLOW_MS) {
      this.slowAt = this.now()
      const [batt, ioreg, therm] = await Promise.all([
        this.exec('pmset', ['-g', 'batt']),
        this.exec('ioreg', ['-rn', 'AppleSmartBattery']),
        this.exec('pmset', ['-g', 'therm']),
      ])
      this.slow = { battery: parseBattery(batt, ioreg), speedLimit: parseSpeedLimit(therm) }
    }

    const total = os.totalmem()
    const used = parseVmStat(vm)?.usedBytes ?? total - os.freemem()
    this.last = {
      at: this.now(),
      host: this.host,
      chip: this.chip,
      cores: cpus.length,
      cpu: { pct, load1: os.loadavg()[0] },
      mem: { usedBytes: Math.min(used, total), totalBytes: total, pressure: parsePressure(pressure), swapUsedBytes: parseSwap(swap) },
      disk,
      ...this.slow,
      uptimeSec: Math.round(os.uptime()),
      top: parseTop(top),
    }
    return this.last
  }
}

async function readDisk(mac: boolean): Promise<SystemStats['disk']> {
  for (const p of mac ? ['/System/Volumes/Data', '/'] : ['/']) {
    try {
      const s = await statfs(p)
      const totalBytes = s.blocks * s.bsize
      return { totalBytes, usedBytes: totalBytes - s.bavail * s.bsize }
    } catch { /* try the next mount */ }
  }
  return null
}
