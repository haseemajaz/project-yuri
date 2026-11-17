/**
 * Pure models for the Home "This Mac" card. The daemon sends raw numbers (`home/system-stats.ts`);
 * this turns them into labels and tones. Heat is real sensor °C when the daemon's reader has it; otherwise
 * the OS thermal state from Electron main (powerMonitor), which only says whether macOS is throttling.
 */

/** Mirrors the daemon's `SystemStats` (apps/daemon/src/home/system-stats.ts). */
export interface SystemStats {
  at: number
  host: string
  chip: string
  cores: number
  cpu: { pct: number | null; load1: number }
  mem: { usedBytes: number; totalBytes: number; pressure: 'normal' | 'warn' | 'critical' | null; swapUsedBytes: number | null }
  disk: { usedBytes: number; totalBytes: number } | null
  battery: { pct: number; charging: boolean; source: 'ac' | 'battery'; remaining: string | null; cycles: number | null } | null
  temps: { cpu: number; ssd: number | null; battery: number | null } | null
  speedLimit: number | null
  uptimeSec: number
  top: { name: string; cpu: number; memBytes: number }[]
}

export type ThermalState = 'unknown' | 'nominal' | 'fair' | 'serious' | 'critical'
export type Tone = 'ok' | 'warn' | 'bad' | 'idle'

export interface Gauge {
  key: 'cpu' | 'mem' | 'disk' | 'heat'
  label: string
  value: string
  sub: string
  /** 0–100 fill for the bar; null draws no bar. */
  fill: number | null
  tone: Tone
}

export function fmtBytes(n: number): string {
  const gb = n / 1024 ** 3
  if (gb >= 100) return `${Math.round(gb)} GB`
  if (gb >= 1) return `${gb.toFixed(1)} GB`
  return `${Math.round(n / 1024 ** 2)} MB`
}

export function fmtUptime(sec: number): string {
  const d = Math.floor(sec / 86400)
  const h = Math.floor((sec % 86400) / 3600)
  const m = Math.floor((sec % 3600) / 60)
  if (d > 0) return `${d}d ${h}h`
  if (h > 0) return `${h}h ${m}m`
  return `${m}m`
}

function pctTone(p: number, warn = 75, bad = 90): Tone {
  return p >= bad ? 'bad' : p >= warn ? 'warn' : 'ok'
}

/** Apple silicon cores idle around 35–45 °C, run 60–80 °C under load and throttle near 100 °C. */
export const HEAT_WARM_C = 70
export const HEAT_HOT_C = 85
const HEAT_SCALE = { min: 30, max: 105 }

function heatFromTemps(t: NonNullable<SystemStats['temps']>, speedLimit: number | null): Gauge {
  const tone: Tone = t.cpu >= HEAT_HOT_C ? 'bad' : t.cpu >= HEAT_WARM_C || speedLimit != null ? 'warn' : 'ok'
  const parts = speedLimit != null ? [`throttled to ${speedLimit}%`] : []
  if (t.battery != null) parts.push(`battery ${t.battery}°`)
  if (t.ssd != null) parts.push(`SSD ${t.ssd}°`)
  return {
    key: 'heat',
    label: 'Heat',
    value: `${t.cpu}°C`,
    sub: parts.join(' · ') || 'CPU',
    fill: ((t.cpu - HEAT_SCALE.min) / (HEAT_SCALE.max - HEAT_SCALE.min)) * 100,
    tone,
  }
}

const HEAT: Record<ThermalState, { value: string; tone: Tone; fill: number | null }> = {
  // The OS state is not a temperature: "nominal" means "not throttling", however warm the chip is.
  nominal: { value: 'Normal', tone: 'ok', fill: 20 },
  fair: { value: 'Warm', tone: 'warn', fill: 50 },
  serious: { value: 'Hot', tone: 'bad', fill: 80 },
  critical: { value: 'Critical', tone: 'bad', fill: 100 },
  unknown: { value: '—', tone: 'idle', fill: null },
}

export function gauges(s: SystemStats, thermal: ThermalState): Gauge[] {
  const out: Gauge[] = []
  const cpu = s.cpu.pct
  out.push({
    key: 'cpu',
    label: 'CPU',
    value: cpu == null ? '—' : `${Math.round(cpu)}%`,
    sub: `load ${s.cpu.load1.toFixed(1)} · ${s.cores} cores`,
    fill: cpu,
    tone: cpu == null ? 'idle' : pctTone(cpu),
  })

  const memPct = (s.mem.usedBytes / s.mem.totalBytes) * 100
  // Pressure is what matters on macOS (a full-looking memory is normal); fall back to the %.
  const memTone: Tone = s.mem.pressure === 'critical' ? 'bad'
    : s.mem.pressure === 'warn' ? 'warn'
    : s.mem.pressure === 'normal' ? 'ok'
    : pctTone(memPct, 85, 95)
  const swap = s.mem.swapUsedBytes ? ` · swap ${fmtBytes(s.mem.swapUsedBytes)}` : ''
  out.push({
    key: 'mem',
    label: 'Memory',
    value: `${Math.round(memPct)}%`,
    sub: `${fmtBytes(s.mem.usedBytes)} of ${fmtBytes(s.mem.totalBytes)}${swap}`,
    fill: memPct,
    tone: memTone,
  })

  if (s.disk) {
    const p = (s.disk.usedBytes / s.disk.totalBytes) * 100
    out.push({
      key: 'disk',
      label: 'Disk',
      value: `${Math.round(p)}%`,
      sub: `${fmtBytes(s.disk.totalBytes - s.disk.usedBytes)} free`,
      fill: p,
      tone: pctTone(p, 85, 95),
    })
  }

  const throttled = s.speedLimit != null
  if (s.temps) {
    out.push(heatFromTemps(s.temps, s.speedLimit))
    return out
  }
  const h = HEAT[thermal] ?? HEAT.unknown
  out.push({
    key: 'heat',
    label: 'Heat',
    value: h.value,
    sub: throttled ? `throttled to ${s.speedLimit}%` : thermal === 'unknown' ? 'not reported' : 'not throttling',
    fill: h.fill,
    tone: throttled && h.tone === 'ok' ? 'warn' : h.tone,
  })
  return out
}

export function batteryText(b: NonNullable<SystemStats['battery']>): { value: string; sub: string; tone: Tone } {
  const state = b.charging ? 'charging' : b.source === 'ac' ? 'on power' : b.remaining ? `${b.remaining} left` : 'on battery'
  const cycles = b.cycles != null ? ` · ${b.cycles} cycles` : ''
  const low = b.source === 'battery'
  const tone: Tone = low && b.pct <= 10 ? 'bad' : low && b.pct <= 20 ? 'warn' : 'ok'
  return { value: `${b.pct}%`, sub: `${state}${cycles}`, tone }
}

/** SVG polyline points for the CPU sparkline in a w×h box (0–100 scale). */
export function sparkPoints(values: number[], w: number, h: number): string {
  if (values.length < 2) return ''
  const step = w / (values.length - 1)
  return values
    .map((v, i) => `${(i * step).toFixed(1)},${(h - (Math.max(0, Math.min(100, v)) / 100) * h).toFixed(1)}`)
    .join(' ')
}
