#!/usr/bin/env node
// Longest tasks on the Electron browser main thread in a Chromium trace, with where they were posted from and what ran inside.
// Usage: node tests/tools/offmain-load-rig/analyze-main-trace.mjs <window.trace.json> [--min-ms 16]
import fs from 'node:fs'

const [file, ...rest] = process.argv.slice(2)
const minMs = rest.includes('--min-ms') ? Number(rest[rest.indexOf('--min-ms') + 1]) : 16
const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
const events = Array.isArray(raw) ? raw : raw.traceEvents
const mainThreads = new Set(
  events
    .filter(
      (event) =>
        event.ph === 'M' && event.name === 'thread_name' && event.args?.name === 'CrBrowserMain'
    )
    .map((event) => `${event.pid}:${event.tid}`)
)
const onMain = events.filter(
  (event) =>
    mainThreads.has(`${event.pid}:${event.tid}`) &&
    event.ph === 'X' &&
    typeof event.dur === 'number'
)
const tasks = onMain.filter((event) =>
  /RunTask|ThreadControllerImpl|MessagePumpCFRunLoop|NSApplication|DoWork/.test(event.name)
)
const top = (tasks.length > 0 ? tasks : onMain).toSorted((a, b) => b.dur - a.dur)
const inside = (outer) =>
  onMain
    .filter(
      (event) =>
        event !== outer && event.ts >= outer.ts && event.ts + event.dur <= outer.ts + outer.dur
    )
    .toSorted((a, b) => b.dur - a.dur)
    .slice(0, 4)
    .map(
      (event) =>
        `${event.name}${event.args?.src_func ? `@${event.args.src_func}` : ''} ${Math.round(event.dur / 1000)}ms`
    )
const spanUs =
  Math.max(...onMain.map((event) => event.ts + event.dur)) -
  Math.min(...onMain.map((event) => event.ts))
const busyUs = tasks.reduce((sum, event) => sum + event.dur, 0)
console.log(
  `main-thread events ${onMain.length}, tasks ${tasks.length}, trace ${Math.round(spanUs / 1000)} ms, task time ${Math.round(busyUs / 1000)} ms`
)
for (const event of top.filter((item) => item.dur >= minMs * 1000).slice(0, 15)) {
  const from = event.args?.src_file
    ? `${event.args.src_file}:${event.args.src_func}`
    : (event.args?.data?.src_func ?? '')
  console.log(
    `${Math.round(event.dur / 1000)}ms ${event.name} ${from} | ${inside(event).join('; ')}`
  )
}
