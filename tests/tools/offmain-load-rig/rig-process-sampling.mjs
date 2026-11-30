// CPU and RSS of the rig copy's processes from ps: main's own thread, every app helper, and the daemon tree.
import { listProcesses, mainThreadCpuMs, windowThreadId } from './rig-process-table.mjs'

export { mainThreadCpuMs, windowThreadId }

/** One process-table read of every process under the app and the daemons, classed by role. */
export function sampleTree(appPid, daemonPids) {
  const rows = listProcesses()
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
        role === 'main'
          ? helperRole(`${child.comm} ${child.args}`)
          : role === 'daemon'
            ? 'daemon-child'
            : role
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
  if (/Renderer|--type=renderer/.test(comm)) {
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
