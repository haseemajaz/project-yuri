import { describe, expect, it } from 'vitest'
import {
  SystemStatsSampler, cpuPct, parseBattery, parsePressure, parseSpeedLimit, parseSwap, parseTop, parseVmStat,
  summariseTemps,
} from './system-stats'

// Shapes captured from macOS 27 on an M1 (numbers synthetic).
const VM_STAT = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                                     4718.
Pages wired down:                             136903.
Pages purgeable:                                   4.
Anonymous pages:                               87620.
Pages occupied by compressor:                 199793.
`

describe('system stats parsers', () => {
  it('counts memory the way Activity Monitor does', () => {
    expect(parseVmStat(VM_STAT)).toEqual({ usedBytes: (87620 - 4 + 136903 + 199793) * 16384 })
    expect(parseVmStat('nonsense')).toBeNull()
  })

  it('maps memory pressure levels', () => {
    expect(parsePressure('1\n')).toBe('normal')
    expect(parsePressure('2')).toBe('warn')
    expect(parsePressure('4')).toBe('critical')
    expect(parsePressure('')).toBeNull()
  })

  it('reads swap used', () => {
    expect(parseSwap('total = 8192.00M  used = 7394.31M  free = 797.69M  (encrypted)')).toBe(Math.round(7394.31 * 1024 ** 2))
    expect(parseSwap('')).toBeNull()
  })

  it('reads the battery on battery and on AC', () => {
    const ioreg = '  |   "CycleCount" = 763\n'
    expect(parseBattery("Now drawing from 'Battery Power'\n -InternalBattery-0 (id=1)\t43%; discharging; 3:03 remaining present: true", ioreg))
      .toEqual({ pct: 43, charging: false, source: 'battery', remaining: '3:03', cycles: 763 })
    expect(parseBattery("Now drawing from 'AC Power'\n -InternalBattery-0 (id=1)\t80%; charging; (no estimate) present: true", ''))
      .toEqual({ pct: 80, charging: true, source: 'ac', remaining: null, cycles: null })
    expect(parseBattery("Now drawing from 'AC Power'\n", '')).toBeNull()
  })

  it('reports a CPU speed limit only when throttled', () => {
    expect(parseSpeedLimit('Note: No thermal warning level has been recorded')).toBeNull()
    expect(parseSpeedLimit('CPU_Scheduler_Limit = 100\nCPU_Speed_Limit = 100')).toBeNull()
    expect(parseSpeedLimit('CPU_Speed_Limit = 72')).toBe(72)
  })

  it('reads the busiest processes, names with spaces kept', () => {
    expect(parseTop(' 34.2 204800 Google Chrome Helper\n  5.0   1024 node\n  1.0 10 a\n  0.5 10 b\n')).toEqual([
      { cpu: 34.2, memBytes: 204800 * 1024, name: 'Google Chrome Helper' },
      { cpu: 5, memBytes: 1024 * 1024, name: 'node' },
      { cpu: 1, memBytes: 10 * 1024, name: 'a' },
    ])
  })

  it('computes CPU % from two snapshots', () => {
    expect(cpuPct({ idle: 100, total: 200 }, { idle: 150, total: 300 })).toBe(50)
    expect(cpuPct({ idle: 100, total: 200 }, { idle: 100, total: 200 })).toBeNull()
  })
})

describe('SystemStatsSampler', () => {
  it('shares a fresh sample and reads slow facts at most every 30 s', async () => {
    let t = 1_000_000
    const calls: string[] = []
    const exec = async (cmd: string, args: string[]) => { calls.push(`${cmd} ${args.join(' ')}`); return '' }
    const s = new SystemStatsSampler(exec, () => t, null)
    const a = await s.sample()
    expect(await s.sample()).toBe(a)
    t += 2_000
    const b = await s.sample()
    expect(b).not.toBe(a)
    expect(b.mem.totalBytes).toBeGreaterThan(0)
    if (process.platform === 'darwin') expect(calls.filter((c) => c === 'pmset -g batt')).toHaveLength(1)
  })
})

describe('temperatures', () => {
  it('takes the hottest M1 core cluster sensor, plus SSD and battery', () => {
    const json = JSON.stringify({
      'pACC MTR Temp Sensor2': 77.8, 'eACC MTR Temp Sensor0': 63.6, 'PMU tdie1': 90,
      'GPU MTR Temp Sensor1': 30, 'NAND CH0 temp': 54.6, 'gas gauge battery': 39,
    })
    // pACC/eACC win over the PMU die sensors when both exist.
    expect(summariseTemps(json)).toEqual({ cpu: 78, ssd: 55, battery: 39 })
  })

  it('falls back to die sensors on chips without ACC names', () => {
    expect(summariseTemps('{"PMU tdie1": 61.2, "PMU tdie4": 66.9}')).toEqual({ cpu: 67, ssd: null, battery: null })
  })

  it('returns null with no CPU sensor or bad output', () => {
    expect(summariseTemps('{}')).toBeNull()
    expect(summariseTemps('{"gas gauge battery": 39}')).toBeNull()
    expect(summariseTemps('')).toBeNull()
    expect(summariseTemps('null')).toBeNull()
  })

  it('reads the sensors at most every 10 s and keeps a good reading over one failed read', async () => {
    let t = 1_000_000
    let reads = 0
    let out = '{"pACC MTR Temp Sensor2": 70}'
    const exec = async (cmd: string) => (cmd === '/x/yuri-temps' ? (reads++, out) : '')
    const s = new SystemStatsSampler(exec, () => t, '/x/yuri-temps')
    expect((await s.sample()).temps?.cpu).toBe(70)
    t += 2_000
    await s.sample()
    expect(reads).toBe(1)
    out = ''
    t += 10_000
    expect((await s.sample()).temps?.cpu).toBe(70)
    t += 31_000
    expect((await s.sample()).temps).toBeNull()
  })
})
