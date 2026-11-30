// macOS `sample` of the app's main thread: native time V8's profiler cannot see (Chromium tasks, IPC routing, AppKit).
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import { appendPidLog } from './rig-app.mjs'

/** Runs `sample` for `seconds` at 1 ms; resolves with the report path (null off macOS or on failure). */
export function sampleMainThread(pid, seconds, file, pidLog) {
  if (process.platform !== 'darwin') {
    return Promise.resolve(null)
  }
  return new Promise((resolve) => {
    const child = spawn('sample', [String(pid), String(seconds), '1', '-mayDie', '-file', file], {
      stdio: 'ignore'
    })
    appendPidLog(pidLog, { kind: 'sample', pid: child.pid, target: pid })
    child.once('exit', (code) => resolve(code === 0 && fs.existsSync(file) ? file : null))
    child.once('error', () => resolve(null))
  })
}

// Electron Framework is only partly symbolized (frames take the nearest exported name), so only markers that are
// real exports count: libuv's loop and V8/node call entries mean the sample is node or JS work; anything else that is
// not a wait is Chromium/Electron's own work on the main thread (message pump, IPC routing, AppKit, compositor).
const NODE_OR_JS =
  /\buv_run\b|node::InternalMakeCallback|node::InternalCallbackScope|v8::Function::Call|\(in <unknown binary>\)/
const WAIT =
  /^(?:mach_msg2_trap|mach_msg_overwrite|mach_msg|kevent|kevent64|__psynch_cvwait|__semwait_signal|__workq_kernreturn|__select|poll)$/

/** Self-sample counts on the main thread, classed by the frames on their path. */
export function parseMainThread(file) {
  const lines = fs.readFileSync(file, 'utf8').split('\n')
  const start = lines.findIndex((line) =>
    /Thread_\d+\s+DispatchQueue_1: com\.apple\.main-thread/.test(line)
  )
  if (start === -1) {
    return null
  }
  const nodes = []
  for (let i = start; i < lines.length; i += 1) {
    const line = lines[i]
    if (i > start && /^\s{4}\d+ Thread_/.test(line)) {
      break
    }
    const match = /^([\s+!:|]*)(\d+) (.*)$/.exec(line)
    if (!match) {
      if (i > start && line.trim() === '') {
        break
      }
      continue
    }
    nodes.push({
      depth: match[1].length,
      count: Number(match[2]),
      raw: match[3],
      symbol: match[3].replace(/\s+\(in [^)]*\).*$/, '').trim()
    })
  }
  const totals = {}
  const stack = []
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i]
    while (stack.length > 0 && stack.at(-1).depth >= node.depth) {
      stack.pop()
    }
    stack.push(node)
    let childSum = 0
    const childDepth = nodes[i + 1]?.depth ?? -1
    if (childDepth > node.depth) {
      for (let j = i + 1; j < nodes.length && nodes[j].depth > node.depth; j += 1) {
        if (nodes[j].depth === childDepth) {
          childSum += nodes[j].count
        }
      }
    }
    const self = node.count - childSum
    if (self <= 0) {
      continue
    }
    const klass = WAIT.test(node.symbol)
      ? 'idle-wait'
      : stack.some((frame) => NODE_OR_JS.test(frame.raw))
        ? 'node+js'
        : 'chromium-native'
    totals[klass] = (totals[klass] ?? 0) + self
  }
  const total = nodes[0]?.count ?? 0
  return { totalSamples: total, selfSamples: totals }
}
