#!/usr/bin/env node
// Reduces each measured window to: main busy split (runtime / shell / host / GC), and a class for every focused echo over 50 ms.
// Usage: node tests/tools/offmain-load-rig/analyze-offmain-load.mjs <work-root> [--out <summary.json>]
import fs from 'node:fs'
import path from 'node:path'
import { frameSource } from '../benchmarks/main-cpuprofile-source-map.mjs'
import { classOfSource, classOfSpan, dirOfSource } from './offmain-load-classes.mjs'

const MISS_MS = 50
const RIG_FRAME = /offmain-load-rig\//

/** Per profile node: { klass, dir } from the nearest owning frame, walking leaf to root. */
function classifier(profile) {
  const byId = new Map(profile.nodes.map((node) => [node.id, node]))
  const parent = new Map()
  for (const node of profile.nodes) {
    for (const child of node.children ?? []) {
      parent.set(child, node.id)
    }
  }
  const cache = new Map()
  const classify = (id) => {
    if (cache.has(id)) {
      return cache.get(id)
    }
    const leaf = byId.get(id).callFrame
    let result
    if (leaf.functionName === '(idle)' || leaf.functionName === '(root)') {
      result = { klass: 'idle' }
    } else if (leaf.functionName === '(program)') {
      result = { klass: 'native' }
    } else if (leaf.functionName === '(garbage collector)') {
      result = { klass: 'gc' }
    } else {
      result = null
      for (let at = id; at !== undefined && !result; at = parent.get(at)) {
        const name = byId.get(at).callFrame.functionName
        if (/__offmainRigInjectedStall/.test(name)) {
          result = { klass: 'injected', dir: 'rig' }
        } else if (/__offmainRigClockMark/.test(name)) {
          result = { klass: 'rig', dir: 'rig-clock' }
        }
      }
      let shared = null
      let library = null
      for (let at = id; at !== undefined && !result; at = parent.get(at)) {
        const frame = byId.get(at).callFrame
        if (RIG_FRAME.test(frame.url)) {
          if (at === id) {
            // The probe wrappers' own time.
            result = { klass: 'rig', dir: 'rig-probe' }
            break
          }
          continue
        }
        const source = frameSource(frame)
        if (!source) {
          continue
        }
        const klass = classOfSource(source.file)
        if (klass === 'shared') {
          shared ??= source.file
          continue
        }
        if (klass === 'library') {
          library ??= source.file
          continue
        }
        if (klass) {
          result = { klass, dir: dirOfSource(source.file), file: source.file }
          break
        }
      }
      if (!result) {
        result = shared
          ? { klass: 'runtime', dir: dirOfSource(shared), file: shared, sharedOnly: true }
          : library
            ? { klass: 'unowned', dir: dirOfSource(library, 2) }
            : {
                klass: 'unowned',
                dir: leaf.url
                  ? leaf.url.replace(/^.*\/(node:|electron\/)/, '$1').slice(0, 60)
                  : leaf.functionName
              }
      }
    }
    cache.set(id, result)
    return result
  }
  return classify
}

/** Sample timestamps (profile clock, us) with their durations. */
function sampleTimes(profile) {
  const times = Array.from({ length: profile.samples.length })
  let t = profile.startTime
  for (let i = 0; i < profile.samples.length; i += 1) {
    t += profile.timeDeltas[i]
    times[i] = t
  }
  const durations = times.map((time, i) => (i + 1 < times.length ? times[i + 1] - time : 250))
  return { times, durations }
}

/** profile clock -> hrtime offset, from the clock-mark busy loop at window start. */
function clockOffset(profile, classify, times, clockMarkHrUs) {
  for (let i = 0; i < profile.samples.length; i += 1) {
    if (classify(profile.samples[i]).dir === 'rig-clock') {
      return times[i] - clockMarkHrUs
    }
  }
  return null
}

/** Enclosing span lookup by hrtime (spans sorted by start; entry points do not nest). */
function spanIndex(spans) {
  const sorted = spans.toSorted((a, b) => a[2] - b[2])
  return (hrUs) => {
    let lo = 0
    let hi = sorted.length - 1
    let found = -1
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      if (sorted[mid][2] <= hrUs) {
        found = mid
        lo = mid + 1
      } else {
        hi = mid - 1
      }
    }
    for (let i = found; i >= 0 && i > found - 4; i -= 1) {
      if (sorted[i][2] <= hrUs && sorted[i][2] + sorted[i][3] >= hrUs) {
        return sorted[i]
      }
    }
    return null
  }
}

/** GC split by who allocated, from the sampling heap profile. */
function allocationShares(heap) {
  if (!heap?.head) {
    return null
  }
  const totals = {}
  // Root-to-leaf, the owner is the deepest owning frame: walk and let deeper owners win.
  const visitDeep = (node, owner) => {
    const source = frameSource(node.callFrame)
    const klass = source ? classOfSource(source.file) : null
    const socketRead = !owner && node.callFrame.functionName === 'onStreamRead' ? 'runtime' : null
    const here =
      klass && klass !== 'library'
        ? klass === 'shared'
          ? (owner ?? 'runtime')
          : klass
        : (owner ?? socketRead)
    totals[here ?? 'unowned'] = (totals[here ?? 'unowned'] ?? 0) + (node.selfSize ?? 0)
    for (const child of node.children ?? []) {
      visitDeep(child, here)
    }
  }
  visitDeep(heap.head, null)
  const sum = Object.values(totals).reduce((a, b) => a + b, 0)
  return Object.fromEntries(
    Object.entries(totals).map(([k, v]) => [k, Math.round((v / sum) * 1000) / 10])
  )
}

function analyzeWindow(dir) {
  const windowPath = path.join(dir, 'main-window.json')
  const profilePath = path.join(dir, 'main.cpuprofile')
  if (!fs.existsSync(windowPath) || !fs.existsSync(profilePath)) {
    return null
  }
  const win = JSON.parse(fs.readFileSync(windowPath, 'utf8'))
  const profile = JSON.parse(fs.readFileSync(profilePath, 'utf8'))
  const heapPath = path.join(dir, 'main.heapprofile')
  const heap = fs.existsSync(heapPath) ? JSON.parse(fs.readFileSync(heapPath, 'utf8')) : null
  const keys = fs.existsSync(path.join(dir, 'keys.json'))
    ? JSON.parse(fs.readFileSync(path.join(dir, 'keys.json'), 'utf8'))
    : []
  const classify = classifier(profile)
  const { times, durations } = sampleTimes(profile)
  const offset = clockOffset(profile, classify, times, win.clockMarkHrUs)
  const findSpan = spanIndex(win.spans)
  const toHr = (profileUs) => profileUs - (offset ?? 0)

  // Busy split for the whole window. A sample with no owning frame takes its entry point's class.
  const split = {}
  const dirs = {}
  const sampleClass = Array.from({ length: profile.samples.length })
  for (let i = 0; i < profile.samples.length; i += 1) {
    const hrUs = toHr(times[i])
    if (hrUs < win.startHrUs || hrUs > win.endHrUs) {
      sampleClass[i] = null
      continue
    }
    let { klass, dir } = classify(profile.samples[i])
    const span = findSpan(hrUs)
    if (klass === 'unowned' || klass === 'native') {
      klass = classOfSpan(span) ?? klass
    }
    const own = span?.[4] === 1 && klass === 'runtime'
    sampleClass[i] = own ? 'runtime-own' : klass
    const ms = durations[i] / 1000
    split[klass] = (split[klass] ?? 0) + ms
    if (klass !== 'idle') {
      const key = `${klass} ${dir ?? '-'}`
      dirs[key] = (dirs[key] ?? 0) + ms
    }
  }
  const busyMs = Object.entries(split)
    .filter(([klass]) => klass !== 'idle')
    .reduce((sum, [, ms]) => sum + ms, 0)
  const wallMs = (win.endHrUs - win.startHrUs) / 1000

  // Per keystroke: what main ran between the key leaving the renderer and main forwarding its echo.
  const epochToHr = (epochMs) => win.epochAtHr.hrUs + (epochMs - win.epochAtHr.epochMs) * 1000
  const misses = []
  const latencies = {
    inputArrival: [],
    inputToDaemonWrite: [],
    arrivalToEchoForward: [],
    echoForwardToRenderer: []
  }
  for (const key of keys) {
    const sendHr = epochToHr(key.sentAt)
    const input = win.inputs.find(([at, data]) => at >= sendHr - 5000 && data === key.ch)
    const echo = win.echoes.find(
      ([at, data]) => at >= (input?.[0] ?? sendHr) && data.includes(key.ch)
    )
    const daemonWrite = input ? win.daemonWrites.find(([at]) => at >= input[0]) : null
    if (input) {
      latencies.inputArrival.push((input[0] - sendHr) / 1000)
      if (daemonWrite) {
        latencies.inputToDaemonWrite.push((daemonWrite[0] - input[0]) / 1000)
      }
      if (echo) {
        latencies.arrivalToEchoForward.push((echo[0] - input[0]) / 1000)
      }
    }
    if (echo && key.echoAt) {
      latencies.echoForwardToRenderer.push(
        key.echoAt - (win.epochAtHr.epochMs + (echo[0] - win.epochAtHr.hrUs) / 1000)
      )
    }
    if (key.ms !== null && key.ms <= MISS_MS) {
      continue
    }
    const endHr = echo ? echo[0] : key.echoAt ? epochToHr(key.echoAt) : sendHr + 3_000_000
    const byClass = {}
    for (let i = 0; i < profile.samples.length; i += 1) {
      const hrUs = toHr(times[i])
      if (hrUs < sendHr || hrUs > endHr || !sampleClass[i]) {
        continue
      }
      const klass = sampleClass[i] === 'runtime' ? 'runtime-background' : sampleClass[i]
      byClass[klass] = (byClass[klass] ?? 0) + durations[i] / 1000
    }
    const busy = Object.entries(byClass).filter(([klass]) => klass !== 'idle')
    const busyMs = busy.reduce((sum, [, ms]) => sum + ms, 0)
    // Main asleep for most of the miss: no main work explains it (the wake gaps), so no busy class owns it.
    const dominant =
      busy.length === 0 || (byClass.idle ?? 0) >= busyMs
        ? 'main-idle'
        : busy.toSorted((a, b) => b[1] - a[1])[0][0]
    misses.push({
      i: key.i,
      ms: key.ms,
      mainWindowMs: (endHr - sendHr) / 1000,
      dominant,
      byClass: roundValues(byClass)
    })
  }
  const missMs = {}
  for (const miss of misses) {
    for (const [klass, ms] of Object.entries(miss.byClass)) {
      missMs[klass] = (missMs[klass] ?? 0) + ms
    }
  }
  const dominantCounts = {}
  for (const miss of misses) {
    dominantCounts[miss.dominant] = (dominantCounts[miss.dominant] ?? 0) + 1
  }
  const gcMs = win.gc.reduce((sum, [, durUs]) => sum + durUs / 1000, 0)
  const longTasks = longTaskSummary(win.spans)
  return {
    window: win.window,
    dir,
    startEpochMs: Math.round(win.epochAtHr.epochMs + (win.startHrUs - win.epochAtHr.hrUs) / 1000),
    endEpochMs: Math.round(win.epochAtHr.epochMs + (win.endHrUs - win.epochAtHr.hrUs) / 1000),
    clockOffsetFound: offset !== null,
    wallMs: Math.round(wallMs),
    busyMs: Math.round(busyMs),
    busyPct: Math.round((busyMs / wallMs) * 1000) / 10,
    splitMs: roundValues(split),
    splitPctOfBusy: Object.fromEntries(
      Object.entries(split)
        .filter(([klass]) => klass !== 'idle')
        .map(([klass, ms]) => [klass, Math.round((ms / busyMs) * 1000) / 10])
    ),
    topDirs: Object.entries(dirs)
      .toSorted((a, b) => b[1] - a[1])
      .slice(0, 25)
      .map(([key, ms]) => [key, Math.round(ms)]),
    gcObservedMs: Math.round(gcMs),
    allocationPct: allocationShares(heap),
    loop: win.loop,
    keys: keys.length,
    misses: misses.length,
    missDominant: dominantCounts,
    missMsByClass: roundValues(missMs),
    worstMisses: misses.toSorted((a, b) => (b.ms ?? 1e9) - (a.ms ?? 1e9)).slice(0, 8),
    mainLatency: Object.fromEntries(
      Object.entries(latencies).map(([name, values]) => [name, pct(values)])
    ),
    longTasks
  }
}

/** Entry-point spans over 16 ms and 50 ms, and the longest few, by label. */
/** Time range only, for windows run without the CPU profile. */
function windowSpan(dir) {
  const windowPath = path.join(dir ?? '', 'main-window.json')
  if (!dir || !fs.existsSync(windowPath)) {
    return null
  }
  const win = JSON.parse(fs.readFileSync(windowPath, 'utf8'))
  return {
    window: win.window,
    profiled: false,
    startEpochMs: Math.round(win.epochAtHr.epochMs + (win.startHrUs - win.epochAtHr.hrUs) / 1000),
    endEpochMs: Math.round(win.epochAtHr.epochMs + (win.endHrUs - win.epochAtHr.hrUs) / 1000)
  }
}

function longTaskSummary(spans) {
  const long = spans.filter((span) => span[3] >= 16_000)
  return {
    over16: long.length,
    over50: long.filter((span) => span[3] >= 50_000).length,
    top: long
      .toSorted((a, b) => b[3] - a[3])
      .slice(0, 10)
      .map(([kind, label, , durUs]) => `${kind}:${label} ${Math.round(durUs / 1000)}ms`)
  }
}

function pct(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b)
  if (sorted.length === 0) {
    return null
  }
  const at = (q) =>
    Math.round(sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] * 10) / 10
  return { n: sorted.length, p50: at(0.5), p99: at(0.99), max: at(1) }
}

function roundValues(object) {
  return Object.fromEntries(
    Object.entries(object).map(([key, value]) => [key, Math.round(value * 10) / 10])
  )
}

const [workRoot, ...rest] = process.argv.slice(2)
const outIndex = rest.indexOf('--out')
const outPath = outIndex === -1 ? path.join(workRoot, 'analysis.ndjson') : rest[outIndex + 1]
const results = fs
  .readFileSync(path.join(workRoot, 'results.ndjson'), 'utf8')
  .split('\n')
  .filter(Boolean)
  .map((line) => JSON.parse(line))
const lines = []
for (const result of results.filter((entry) => entry.kind === 'window')) {
  const analysis = result.probes?.profile ? analyzeWindow(result.dir) : windowSpan(result.dir)
  lines.push(
    JSON.stringify({
      run: result.run,
      profile: result.profile,
      round: result.round,
      window: result.window,
      analysis
    })
  )
}
fs.writeFileSync(outPath, `${lines.join('\n')}\n`)
console.log(`analyzed ${lines.length} windows -> ${outPath}`)
