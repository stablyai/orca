// Machine load beside a rig run: every few seconds, total CPU %, CPU % of processes that are not the rig's, free memory.
// The rig's processes are those whose command line names the work root or this checkout, and their descendants.
// Usage: node rig-machine-load.mjs <work-root> [--every-s 5] (until stopped); appends to <work-root>/machine-load.ndjson
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { listProcesses } from './rig-process-table.mjs'

const workRoot = path.resolve(process.argv[2])
const everyMs =
  Number(
    process.argv.includes('--every-s') ? process.argv[process.argv.indexOf('--every-s') + 1] : 5
  ) * 1000
const repoRoot = path.resolve(import.meta.dirname, '..', '..', '..')
const markers = [workRoot, repoRoot].map((marker) => marker.toLowerCase())
const out = path.join(workRoot, 'machine-load.ndjson')
const cores = os.availableParallelism()

function rigPids(rows) {
  const mine = new Set(
    rows
      .filter((row) =>
        markers.some((marker) => `${row.comm} ${row.args}`.toLowerCase().includes(marker))
      )
      .map((row) => row.pid)
  )
  const children = new Map()
  for (const row of rows) {
    children.set(row.ppid, [...(children.get(row.ppid) ?? []), row.pid])
  }
  const stack = [...mine]
  while (stack.length > 0) {
    for (const child of children.get(stack.pop()) ?? []) {
      if (!mine.has(child)) {
        mine.add(child)
        stack.push(child)
      }
    }
  }
  mine.add(process.pid)
  return mine
}

let previous = null
for (;;) {
  const at = Date.now()
  const rows = listProcesses().filter((row) => row.pid > 4)
  if (previous) {
    const wallMs = at - previous.at
    const mine = rigPids(rows)
    let rig = 0
    let others = 0
    const topOthers = []
    for (const row of rows) {
      const before = previous.cpu.get(row.pid)
      if (before === undefined || row.cpuMs < before) {
        continue
      }
      const pct = ((row.cpuMs - before) / wallMs / cores) * 100
      if (mine.has(row.pid)) {
        rig += pct
      } else {
        others += pct
        topOthers.push([pct, row.comm.split(/[\\/]/).at(-1).slice(0, 40)])
      }
    }
    const line = {
      at,
      wallMs,
      cores,
      totalCpuPct: Math.round((rig + others) * 10) / 10,
      rigCpuPct: Math.round(rig * 10) / 10,
      othersCpuPct: Math.round(others * 10) / 10,
      freeMemMb: Math.round(os.freemem() / 1048576),
      topOthers: topOthers
        .sort((a, b) => b[0] - a[0])
        .slice(0, 3)
        .map(([pct, name]) => `${name} ${pct.toFixed(1)}`)
    }
    fs.appendFileSync(out, `${JSON.stringify(line)}\n`)
  }
  previous = { at, cpu: new Map(rows.map((row) => [row.pid, row.cpuMs])) }
  await new Promise((resolve) => setTimeout(resolve, everyMs))
}
