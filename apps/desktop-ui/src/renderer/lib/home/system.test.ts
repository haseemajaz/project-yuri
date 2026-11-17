import { describe, expect, it } from 'vitest'
import { batteryText, fmtBytes, fmtUptime, gauges, sparkPoints, type SystemStats } from './system'

const GB = 1024 ** 3
const base: SystemStats = {
  at: 1, host: 'Mac', chip: 'Apple M1', cores: 8,
  cpu: { pct: 29.4, load1: 5.54 },
  mem: { usedBytes: 6.5 * GB, totalBytes: 8 * GB, pressure: 'warn', swapUsedBytes: 7.4 * GB },
  disk: { usedBytes: 444 * GB, totalBytes: 460 * GB },
  battery: { pct: 42, charging: false, source: 'battery', remaining: '2:33', cycles: 763 },
  temps: null, speedLimit: null, uptimeSec: 68221, top: [],
}

describe('This Mac card model', () => {
  it('builds the four gauges with tones', () => {
    const g = gauges(base, 'nominal')
    expect(g.map((x) => [x.key, x.value, x.tone])).toEqual([
      ['cpu', '29%', 'ok'], ['mem', '81%', 'warn'], ['disk', '97%', 'bad'], ['heat', 'Normal', 'ok'],
    ])
    expect(g[0].sub).toBe('load 5.5 · 8 cores')
    expect(g[1].sub).toBe('6.5 GB of 8.0 GB · swap 7.4 GB')
    expect(g[2].sub).toBe('16.0 GB free')
  })

  it('reads memory tone from pressure, not the %', () => {
    expect(gauges({ ...base, mem: { ...base.mem, usedBytes: 7.9 * GB, pressure: 'normal' } }, 'nominal')[1].tone).toBe('ok')
  })

  it('shows heat states and throttling', () => {
    expect(gauges(base, 'serious')[3]).toMatchObject({ value: 'Hot', tone: 'bad' })
    expect(gauges({ ...base, speedLimit: 70 }, 'nominal')[3]).toMatchObject({ tone: 'warn', sub: 'throttled to 70%' })
    expect(gauges(base, 'unknown')[3]).toMatchObject({ value: '—', fill: null, sub: 'not reported' })
  })

  it('shows real CPU °C when the sensors are read', () => {
    const t = { cpu: 78, ssd: 55, battery: 39 }
    expect(gauges({ ...base, temps: t }, 'nominal')[3]).toMatchObject({
      value: '78°C', tone: 'warn', sub: 'battery 39° · SSD 55°', fill: 64,
    })
    expect(gauges({ ...base, temps: { ...t, cpu: 52 } }, 'nominal')[3].tone).toBe('ok')
    expect(gauges({ ...base, temps: { ...t, cpu: 92 } }, 'nominal')[3].tone).toBe('bad')
    expect(gauges({ ...base, temps: { cpu: 52, ssd: null, battery: null }, speedLimit: 60 }, 'nominal')[3])
      .toMatchObject({ tone: 'warn', sub: 'throttled to 60%' })
  })

  it('handles a first sample with no CPU delta and no disk', () => {
    const g = gauges({ ...base, cpu: { pct: null, load1: 1 }, disk: null }, 'nominal')
    expect(g.map((x) => x.key)).toEqual(['cpu', 'mem', 'heat'])
    expect(g[0]).toMatchObject({ value: '—', tone: 'idle' })
  })

  it('describes the battery', () => {
    expect(batteryText(base.battery!)).toEqual({ value: '42%', sub: '2:33 left · 763 cycles', tone: 'ok' })
    expect(batteryText({ ...base.battery!, pct: 8, remaining: null, cycles: null }).tone).toBe('bad')
    expect(batteryText({ ...base.battery!, pct: 8, source: 'ac', charging: true }).sub).toBe('charging · 763 cycles')
  })

  it('formats sizes, uptime and the sparkline', () => {
    expect(fmtBytes(512 * 1024 ** 2)).toBe('512 MB')
    expect(fmtBytes(460 * GB)).toBe('460 GB')
    expect(fmtUptime(68221)).toBe('18h 57m')
    expect(fmtUptime(3 * 86400 + 7200)).toBe('3d 2h')
    expect(fmtUptime(300)).toBe('5m')
    expect(sparkPoints([0], 100, 10)).toBe('')
    expect(sparkPoints([0, 100, 50], 100, 10)).toBe('0.0,10.0 50.0,0.0 100.0,5.0')
  })
})
