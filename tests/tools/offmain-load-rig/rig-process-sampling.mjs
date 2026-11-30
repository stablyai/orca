// CPU and RSS of the rig copy's processes from ps: main's own thread, every app helper, and the daemon tree.
import { execFileSync } from 'node:child_process'

const cpuTimeMs = (text) => {
  const parts = text.trim().split(':').map(Number)
  return parts.reduce((total, part) => total * 60 + part, 0) * 1000
}

/** Main thread only (the first thread ps -M lists), user + system ms; null if ps can't read it. */
export function mainThreadCpuMs(pid) {
  try {
    const lines = execFileSync('ps', ['-M', '-p', String(pid)], {
      encoding: 'utf8',
      env: { ...process.env, LC_ALL: 'C' }
    })
      .split('\n')
      .filter(Boolean)
    const header = lines[0].trim().split(/\s+/)
    const row = lines[1].trim().split(/\s+/)
    // Rows are left-aligned under the header up to COMMAND.
    const stime = row[header.indexOf('STIME')]
    const utime = row[header.indexOf('UTIME')]
    return cpuTimeMs(stime) + cpuTimeMs(utime)
  } catch {
    return null
  }
}

/** One ps read of every process under the app and the daemons, classed by role. */
export function sampleTree(appPid, daemonPids) {
  const rows = execFileSync('ps', ['-axo', 'pid=,ppid=,rss=,time=,comm='], {
    encoding: 'utf8',
    env: { ...process.env, LC_ALL: 'C' }
  })
    .split('\n')
    .map((line) => /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line))
    .filter(Boolean)
    .map(([, pid, ppid, rss, time, comm]) => ({
      pid: Number(pid),
      ppid: Number(ppid),
      rssKb: Number(rss),
      cpuMs: cpuTimeMs(time),
      comm
    }))
  const children = new Map()
  for (const row of rows) {
    children.set(row.ppid, [...(children.get(row.ppid) ?? []), row])
  }
  const byPid = new Map(rows.map((row) => [row.pid, row]))
  const out = []
  const walk = (row, role) => {
    out.push({ ...row, role })
    for (const child of children.get(row.pid) ?? []) {
      walk(
        child,
        role === 'main' ? helperRole(child.comm) : role === 'daemon' ? 'daemon-child' : role
      )
    }
  }
  if (byPid.has(appPid)) {
    walk(byPid.get(appPid), 'main')
  }
  for (const pid of daemonPids) {
    if (byPid.has(pid)) {
      walk(byPid.get(pid), 'daemon')
    }
  }
  return { at: Date.now(), processes: out }
}

function helperRole(comm) {
  if (/Renderer/.test(comm)) {
    return 'renderer'
  }
  if (/GPU/.test(comm)) {
    return 'gpu'
  }
  if (/Helper/.test(comm)) {
    return 'helper'
  }
  return 'main-child'
}

/** CPU % per role between two samples (processes in both), and RSS per role at the later one. */
export function diffTree(before, after) {
  const wallMs = after.at - before.at
  const prior = new Map(before.processes.map((row) => [row.pid, row]))
  const roles = {}
  for (const row of after.processes) {
    const role = (roles[row.role] ??= { cpuPct: 0, rssMb: 0, count: 0 })
    const was = prior.get(row.pid)
    role.cpuPct += was ? ((row.cpuMs - was.cpuMs) / wallMs) * 100 : 0
    role.rssMb += row.rssKb / 1024
    role.count += 1
  }
  for (const role of Object.values(roles)) {
    role.cpuPct = Math.round(role.cpuPct * 10) / 10
    role.rssMb = Math.round(role.rssMb)
  }
  return { wallMs, roles }
}
