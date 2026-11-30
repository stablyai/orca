#!/usr/bin/env node
// Rolls results.ndjson + analysis.ndjson up per (profile, window) across rounds: mean and spread of every base metric,
// the runtime/shell split of main busy time, and the class of every focused echo over 50 ms.
// Usage: node tests/tools/offmain-load-rig/summarize-offmain-load.mjs <work-root> > summary.md
import fs from 'node:fs'
import path from 'node:path'

const workRoot = process.argv[2]
const read = (name) =>
  fs
    .readFileSync(path.join(workRoot, name), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
const results = read('results.ndjson')
const analysis = new Map(
  read('analysis.ndjson').map((entry) => [`${entry.run}|${entry.window}`, entry.analysis])
)

const mean = (values) => values.reduce((a, b) => a + b, 0) / values.length
const sd = (values) =>
  values.length < 2
    ? 0
    : Math.sqrt(values.reduce((a, b) => a + (b - mean(values)) ** 2, 0) / (values.length - 1))
const fmt = (values, digits = 1) => {
  const clean = values.filter((value) => Number.isFinite(value))
  if (clean.length === 0) {
    return 'n/a'
  }
  const m = mean(clean).toFixed(digits)
  return clean.length > 1 ? `${m} ± ${sd(clean).toFixed(digits)}` : m
}
const range = (values, digits = 1) => {
  const clean = values.filter((value) => Number.isFinite(value))
  return clean.length === 0
    ? 'n/a'
    : `${Math.min(...clean).toFixed(digits)}–${Math.max(...clean).toFixed(digits)}`
}

const windows = results.filter((entry) => entry.kind === 'window')
const groups = new Map()
for (const entry of windows) {
  const key = `${entry.profile}|${entry.window}`
  groups.set(key, [
    ...(groups.get(key) ?? []),
    {
      ...entry,
      span: analysis.get(`${entry.run}|${entry.window}`) ?? null,
      analysis: analysis.get(`${entry.run}|${entry.window}`)?.splitMs
        ? analysis.get(`${entry.run}|${entry.window}`)
        : null
    }
  ])
}
const order = ['small', 'p300', 'p1900']
const keys = [...groups.keys()].sort((a, b) => {
  const [pa, wa] = a.split('|')
  const [pb, wb] = b.split('|')
  return order.indexOf(pa) - order.indexOf(pb) || wa.localeCompare(wb)
})

const out = []
const line = (text = '') => out.push(text)

line('## Base metrics per workload (mean ± sd across runs)')
line()
line(
  '| profile | window | runs | echo p50 ms | echo p99 ms | echo max ms | loop p99 ms | loop max ms | main thread CPU % | main process CPU % |'
)
line('|---|---|---|---|---|---|---|---|---|---|')
for (const key of keys) {
  const rows = groups.get(key)
  const [profile, window] = key.split('|')
  line(
    `| ${profile} | ${window} | ${rows.length} | ${fmt(rows.map((r) => r.echo?.p50))} | ${fmt(rows.map((r) => r.echo?.p99))} | ${fmt(rows.map((r) => r.echo?.max))} | ${fmt(rows.map((r) => r.mainLoop?.p99Ms))} | ${fmt(rows.map((r) => r.mainLoop?.maxMs))} | ${fmt(rows.map((r) => r.mainThreadCpuPct))} | ${fmt(rows.map((r) => r.mainProcessCpuPct))} |`
  )
}
line()

line("## Runtime vs Electron-only, % of the whole main thread's busy time (mean ± sd across runs)")
line()
line(
  'Whole main thread = V8-visible work (CPU profile) + Chromium/Electron native work outside V8. Native comes from `sample` on macOS (the matching `*-native` window) and from main-thread CPU minus V8 busy elsewhere. GC is split by who allocated (sampling heap profile). "Unattributed" is V8 native frames and node internals with no Orca caller.'
)
line()
line(
  '| profile | window | main busy % of wall | runtime % | Electron-only % (shell JS + Chromium native) | of which Chromium native % | host % | unattributed % |'
)
line('|---|---|---|---|---|---|---|---|')
const NATIVE_PARTNER = {
  idle: 'idle-native',
  'idle-profiled': 'idle-native',
  's10x5-browser': 's10x5-browser-native'
}
const nativePct = (profile, run, window) => {
  const partner = NATIVE_PARTNER[window] ?? 's10x5-native'
  const rows =
    groups.get(`${profile}|${partner}`) ??
    groups.get(`${profile}|s10x5-native`) ??
    (partner === 'idle-native' ? null : groups.get(`${profile}|s10x5-browser-native`)) ??
    []
  const own = rows.find((r) => r.run === run) ?? rows[0]
  const self = own?.nativeMainThread?.selfSamples
  if (self) {
    return ((self['chromium-native'] ?? 0) / own.nativeMainThread.totalSamples) * 100
  }
  // No sampler (Windows): main-thread CPU of the probe-free partner minus what V8 saw busy in the probed window.
  const probeFree = groups
    .get(`${profile}|${partner === 'idle-native' ? 'idle' : 's10x5-noprobe'}`)
    ?.find((r) => r.run === run)
  const probed = groups
    .get(`${profile}|${partner === 'idle-native' ? 'idle-profiled' : 's10x5'}`)
    ?.find((r) => r.run === run)
  if (probeFree?.mainThreadCpuPct == null || !probed?.analysis) {
    return Number.NaN
  }
  return Math.max(0, probeFree.mainThreadCpuPct - probed.analysis.busyPct)
}
const wholeSplits = new Map()
for (const key of keys) {
  const [profile, window] = key.split('|')
  if (/native|noprobe|stall|trace|startup|terminal-create/.test(window)) {
    continue
  }
  const rows = groups.get(key).filter((r) => r.analysis)
  const parts = rows.map((r) => {
    const a = r.analysis
    const v8 = a.busyPct
    const pct = (klass) => ((a.splitPctOfBusy[klass] ?? 0) / 100) * v8
    const owned = ['runtime', 'shell', 'host'].reduce(
      (sum, klass) => sum + (a.allocationPct?.[klass] ?? 0),
      0
    )
    const gcShare = (klass) =>
      owned ? (a.allocationPct[klass] ?? 0) / owned : klass === 'runtime' ? 1 : 0
    const native = nativePct(profile, r.run, window)
    const total = v8 - pct('rig') + (Number.isFinite(native) ? native : 0)
    const runtime = pct('runtime') + pct('gc') * gcShare('runtime')
    const shellJs = pct('shell') + pct('gc') * gcShare('shell')
    const host = pct('host') + pct('gc') * gcShare('host')
    const unattributed = pct('native') + pct('unowned')
    const share = (value) => (total ? (value / total) * 100 : Number.NaN)
    return {
      busy: total,
      runtime: share(runtime),
      electron: share(shellJs + (Number.isFinite(native) ? native : 0)),
      chromium: share(Number.isFinite(native) ? native : 0),
      host: share(host),
      unattributed: share(unattributed)
    }
  })
  if (parts.length === 0) {
    continue
  }
  wholeSplits.set(key, parts)
  const col = (name) => fmt(parts.map((p) => p[name]))
  line(
    `| ${profile} | ${window} | ${col('busy')} | ${col('runtime')} | ${col('electron')} | ${col('chromium')} | ${col('host')} | ${col('unattributed')} |`
  )
}
line()

line('## Main busy split, V8-visible work (JS + GC + V8 native), % of busy (mean across runs)')
line()
const CLASSES = ['runtime', 'shell', 'host', 'gc', 'native', 'unowned', 'rig', 'injected']
line(
  `| profile | window | V8 busy % of wall | ${CLASSES.join(' | ')} | GC by allocator (runtime/shell/host %) |`
)
line(`|---|---|---|${CLASSES.map(() => '---').join('|')}|---|`)
for (const key of keys) {
  const rows = groups.get(key).filter((r) => r.analysis)
  if (rows.length === 0) {
    continue
  }
  const [profile, window] = key.split('|')
  const cells = CLASSES.map((klass) => fmt(rows.map((r) => r.analysis.splitPctOfBusy[klass] ?? 0)))
  const alloc = ['runtime', 'shell', 'host']
    .map((klass) =>
      fmt(
        rows.map((r) => ownedShare(r.analysis.allocationPct, klass)),
        0
      )
    )
    .join(' / ')
  line(
    `| ${profile} | ${window} | ${fmt(rows.map((r) => r.analysis.busyPct))} | ${cells.join(' | ')} | ${alloc} |`
  )
}
line()

line(
  '## Whole main thread (macOS `sample`, probes off): node+JS vs Chromium/Electron native, % of non-idle samples'
)
line()
line(
  '| profile | window | runs | non-idle % of wall | node+JS % | Chromium-native % | main thread CPU % (ps) |'
)
line('|---|---|---|---|---|---|---|')
for (const key of keys) {
  const rows = groups.get(key).filter((r) => r.nativeMainThread)
  if (rows.length === 0) {
    continue
  }
  const [profile, window] = key.split('|')
  const parts = rows.map((r) => {
    const self = r.nativeMainThread.selfSamples
    const busy = (self['node+js'] ?? 0) + (self['chromium-native'] ?? 0)
    return {
      busyPct: (busy / r.nativeMainThread.totalSamples) * 100,
      js: ((self['node+js'] ?? 0) / busy) * 100,
      native: ((self['chromium-native'] ?? 0) / busy) * 100
    }
  })
  line(
    `| ${profile} | ${window} | ${rows.length} | ${fmt(parts.map((p) => p.busyPct))} | ${fmt(parts.map((p) => p.js))} | ${fmt(parts.map((p) => p.native))} | ${fmt(rows.map((r) => r.mainThreadCpuPct))} |`
  )
}
line()

line('## Focused echoes over 50 ms: what main ran between the key and its echo')
line()
line(
  '| profile | window | keys | misses | dominant class (count) | miss ms by class (sum over runs) |'
)
line('|---|---|---|---|---|---|')
const k0 = { total: 0, shell: 0, idle: 0, shellMs: 0, busyMs: 0 }
for (const key of keys) {
  const rows = groups.get(key).filter((r) => r.analysis)
  if (rows.length === 0) {
    continue
  }
  const [profile, window] = key.split('|')
  const dominant = {}
  const byClass = {}
  let misses = 0
  for (const row of rows) {
    misses += row.analysis.misses
    for (const [klass, count] of Object.entries(row.analysis.missDominant)) {
      dominant[klass] = (dominant[klass] ?? 0) + count
    }
    for (const [klass, ms] of Object.entries(row.analysis.missMsByClass)) {
      byClass[klass] = (byClass[klass] ?? 0) + ms
    }
  }
  if (window !== 's10x5-stall200') {
    k0.total += misses
    k0.shell += dominant.shell ?? 0
    k0.idle += dominant['main-idle'] ?? 0
    k0.shellMs += byClass.shell ?? 0
    k0.busyMs += Object.entries(byClass)
      .filter(([klass]) => klass !== 'idle')
      .reduce((sum, [, ms]) => sum + ms, 0)
  }
  const show = (object) =>
    Object.entries(object)
      .sort((a, b) => b[1] - a[1])
      .map(([klass, value]) => `${klass} ${Math.round(value)}`)
      .join(', ') || '-'
  line(
    `| ${profile} | ${window} | ${rows.reduce((sum, r) => sum + r.analysis.keys, 0)} | ${misses} | ${show(dominant)} | ${show(byClass)} |`
  )
}
line()
line(
  `K0 (all windows except the injected stall): ${k0.total} misses; ${k0.idle} had main asleep for most of the miss (main-idle: no main work explains them); of the other ${k0.total - k0.idle}, ${k0.shell} dominated by shell work; shell is ${k0.busyMs ? ((k0.shellMs / k0.busyMs) * 100).toFixed(1) : 'n/a'}% of the busy main time inside miss windows.`
)
line()

line('## Main-side keystroke path (ms, mean of per-run p50 / p99)')
line()
line(
  '| profile | window | key leaves renderer → main dispatch | main dispatch → daemon write | main dispatch → echo forwarded | echo forwarded → renderer |'
)
line('|---|---|---|---|---|---|')
for (const key of keys) {
  const rows = groups.get(key).filter((r) => r.analysis?.mainLatency?.inputArrival)
  if (rows.length === 0) {
    continue
  }
  const [profile, window] = key.split('|')
  const cell = (name) =>
    `${fmt(rows.map((r) => r.analysis.mainLatency[name]?.p50))} / ${fmt(rows.map((r) => r.analysis.mainLatency[name]?.p99))}`
  line(
    `| ${profile} | ${window} | ${cell('inputArrival')} | ${cell('inputToDaemonWrite')} | ${cell('arrivalToEchoForward')} | ${cell('echoForwardToRenderer')} |`
  )
}
line()

line('## Idle (5 min, no input): CPU % and RSS MB by process role (mean ± sd)')
line()
line(
  '| profile | main CPU % | renderer CPU % | helpers CPU % | daemon tree CPU % | main RSS MB | renderer RSS MB | helpers RSS MB | daemon tree RSS MB | main RSS peak MB |'
)
line('|---|---|---|---|---|---|---|---|---|---|')
for (const profile of order) {
  const rows = groups.get(`${profile}|idle`)
  if (!rows) {
    continue
  }
  const role = (name, field) => rows.map((r) => r.roles?.[name]?.[field] ?? 0)
  const daemon = (field) =>
    rows.map((r) => (r.roles?.daemon?.[field] ?? 0) + (r.roles?.['daemon-child']?.[field] ?? 0))
  const helpers = (field) =>
    rows.map(
      (r) =>
        (r.roles?.helper?.[field] ?? 0) +
        (r.roles?.gpu?.[field] ?? 0) +
        (r.roles?.['main-child']?.[field] ?? 0)
    )
  line(
    `| ${profile} | ${fmt(role('main', 'cpuPct'))} | ${fmt(role('renderer', 'cpuPct'))} | ${fmt(helpers('cpuPct'))} | ${fmt(daemon('cpuPct'))} | ${fmt(role('main', 'rssMb'), 0)} | ${fmt(role('renderer', 'rssMb'), 0)} | ${fmt(helpers('rssMb'), 0)} | ${fmt(daemon('rssMb'), 0)} | ${fmt(
      rows.map((r) => r.rssPeakMb?.main),
      0
    )} |`
  )
}
line()

line('## Startup milestones (ms since main start; mean ± sd)')
line()
const MILESTONES = [
  'store-loaded',
  'did-finish-load',
  'first-window-startup-services-ready',
  'local-pty-startup-ready',
  'renderer-session-get-done',
  'renderer-startup-hydration-done'
]
line(`| profile | phase | session-ready ms (rig clock) | ${MILESTONES.join(' | ')} |`)
line(`|---|---|---|${MILESTONES.map(() => '---').join('|')}|`)
for (const profile of order) {
  for (const [phase, rows] of [
    ['cold', results.filter((r) => r.profile === profile && r.kind === 'startup')],
    [
      'restore',
      results.filter(
        (r) => r.profile === profile && r.window === 'restore-burst' && r.kind === 'window'
      )
    ]
  ]) {
    if (rows.length === 0) {
      continue
    }
    const at = (event) => rows.map((r) => r.startup?.find((m) => m.event === event)?.t)
    line(
      `| ${profile} | ${phase} | ${fmt(
        rows.map((r) => r.readyMs),
        0
      )} | ${MILESTONES.map((event) => fmt(at(event), 0)).join(' | ')} |`
    )
  }
}
line()

line('## Longest entry-point spans (all runs)')
line()
for (const key of keys) {
  const tops = groups
    .get(key)
    .flatMap((r) => r.analysis?.longTasks?.top ?? [])
    .filter((label) => !label.includes('__offmainRig'))
  if (tops.length > 0) {
    line(`- ${key.replace('|', ' / ')}: ${tops.slice(0, 6).join('; ')}`)
  }
}
line()
line('## Top main busy sources (sum of runs, ms)')
line()
for (const key of keys) {
  const sums = {}
  for (const row of groups.get(key)) {
    for (const [name, ms] of row.analysis?.topDirs ?? []) {
      sums[name] = (sums[name] ?? 0) + ms
    }
  }
  const top = Object.entries(sums)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
  if (top.length > 0) {
    line(`- ${key.replace('|', ' / ')}: ${top.map(([name, ms]) => `${name} ${ms}`).join('; ')}`)
  }
}
line()
line(
  `Ranges (min–max across runs) of echo p99 per window: ${keys.map((key) => `${key.replace('|', '/')} ${range(groups.get(key).map((r) => r.echo?.p99))}`).join('; ')}`
)

function ownedShare(allocation, klass) {
  if (!allocation) {
    return Number.NaN
  }
  const owned = ['runtime', 'shell', 'host'].reduce((sum, name) => sum + (allocation[name] ?? 0), 0)
  return owned ? ((allocation[klass] ?? 0) / owned) * 100 : Number.NaN
}

line()
line('## Background load during each window (other processes, % of all cores; free memory)')
line()
const loadFile = path.join(workRoot, 'machine-load.ndjson')
const load = fs.existsSync(loadFile)
  ? fs
      .readFileSync(loadFile, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((text) => JSON.parse(text))
  : []
const HEAVY_PCT = 20
line(
  `Heavy = other processes averaged ${HEAVY_PCT}% or more of all cores during the window. "missing" = the sampler was not running yet.`
)
line()
line(
  '| profile | round | window | others CPU % avg / max | total CPU % avg | free MB min | flag | echo p99 | main busy split runtime % |'
)
line('|---|---|---|---|---|---|---|---|---|')
for (const key of keys) {
  for (const row of groups.get(key)) {
    const span = row.span
    const samples = span
      ? load.filter((entry) => entry.at >= span.startEpochMs && entry.at <= span.endEpochMs)
      : []
    const [profile, window] = key.split('|')
    if (samples.length === 0) {
      line(
        `| ${profile} | ${row.round} | ${window} | missing | missing | missing | - | ${row.echo?.p99 ?? '-'} | ${wholeRuntime(row) ?? '-'} |`
      )
      continue
    }
    const others = samples.map((entry) => entry.othersCpuPct)
    const avg = mean(others)
    line(
      `| ${profile} | ${row.round} | ${window} | ${avg.toFixed(1)} / ${Math.max(...others).toFixed(1)} | ${mean(samples.map((entry) => entry.totalCpuPct)).toFixed(1)} | ${Math.min(...samples.map((entry) => entry.freeMemMb))} | ${avg >= HEAVY_PCT ? 'HEAVY' : ''} | ${row.echo?.p99 ?? '-'} | ${wholeRuntime(row) ?? '-'} |`
    )
  }
}

function wholeRuntime(row) {
  const parts = wholeSplits.get(`${row.profile}|${row.window}`)
  const index = groups
    .get(`${row.profile}|${row.window}`)
    .filter((r) => r.analysis)
    .indexOf(row)
  return parts && index !== -1 && parts[index] ? parts[index].runtime.toFixed(1) : null
}

console.log(out.join('\n'))
