// One read of the OS process table (ps on macOS/Linux, CIM on Windows), and the rig copy's own daemons found from it.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const cpuTimeMs = (text) =>
  text
    .trim()
    .split(':')
    .map(Number)
    .reduce((total, part) => total * 60 + part, 0) * 1000

function powershell(script) {
  return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024
  })
}

/** Every process: { pid, ppid, rssKb, cpuMs, comm, args, startedAtMs }. */
export function listProcesses() {
  if (process.platform === 'win32') {
    const rows = JSON.parse(
      powershell(
        'Get-CimInstance Win32_Process | ForEach-Object { [pscustomobject]@{ p=$_.ProcessId; pp=$_.ParentProcessId; ws=$_.WorkingSetSize; k=$_.KernelModeTime; u=$_.UserModeTime; n=$_.Name; c=$_.CommandLine; s=if ($_.CreationDate) { ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() } else { 0 } } } | ConvertTo-Json -Compress'
      )
    )
    return rows.map((row) => ({
      pid: row.p,
      ppid: row.pp,
      rssKb: Number(row.ws ?? 0) / 1024,
      cpuMs: (Number(row.k ?? 0) + Number(row.u ?? 0)) / 10_000,
      comm: row.n ?? '',
      args: row.c ?? '',
      startedAtMs: row.s
    }))
  }
  return execFileSync('ps', ['-axww', '-o', 'pid=,ppid=,rss=,time=,comm='], {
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
      comm,
      args: '',
      startedAtMs: 0
    }))
}

/** Main thread only: user + system ms (the first thread on macOS, the oldest on Windows); null if unreadable. */
export function mainThreadCpuMs(pid) {
  try {
    if (process.platform === 'win32') {
      const text = powershell(
        `(Get-Process -Id ${Number(pid)}).Threads | Sort-Object StartTime | Select-Object -First 1 | ForEach-Object { $_.TotalProcessorTime.TotalMilliseconds }`
      )
      return Number(text.trim())
    }
    const lines = execFileSync('ps', ['-M', '-p', String(pid)], {
      encoding: 'utf8',
      env: { ...process.env, LC_ALL: 'C' }
    })
      .split('\n')
      .filter(Boolean)
    const header = lines[0].trim().split(/\s+/)
    const row = lines[1].trim().split(/\s+/)
    return cpuTimeMs(row[header.indexOf('STIME')]) + cpuTimeMs(row[header.indexOf('UTIME')])
  } catch {
    return null
  }
}

/** Windows: daemons whose pid record names a live process launched for that record with its nonce. */
export function readWindowsDaemonPids(userDataDir) {
  const daemonDir = path.join(userDataDir, 'daemon')
  if (!fs.existsSync(daemonDir)) {
    return []
  }
  const records = fs
    .readdirSync(daemonDir)
    .filter((name) => name.endsWith('.pid'))
    .map((name) => {
      try {
        return {
          path: path.join(daemonDir, name),
          record: JSON.parse(fs.readFileSync(path.join(daemonDir, name), 'utf8'))
        }
      } catch {
        return null
      }
    })
    .filter((entry) => Number.isInteger(entry?.record?.pid) && entry.record.launchNonce)
  if (records.length === 0) {
    return []
  }
  const live = new Map(listProcesses().map((row) => [row.pid, row]))
  return records
    .filter(({ record }) => live.get(record.pid)?.args?.includes(record.launchNonce))
    .map(({ record }) => record.pid)
}

/** Windows: stop each verified daemon and its whole tree by PID. */
export function stopWindowsDaemons(userDataDir) {
  const pids = readWindowsDaemonPids(userDataDir)
  for (const pid of pids) {
    try {
      execFileSync('taskkill', ['/pid', String(pid), '/t', '/f'], {
        stdio: 'ignore',
        windowsHide: true
      })
    } catch {
      // Already gone.
    }
  }
  return pids
}

// `node rig-process-table.mjs --self-test`: burns ~1 s on this thread and reads it back, to prove the probe on a machine.
if (process.argv[1] === import.meta.filename && process.argv.includes('--self-test')) {
  const before = mainThreadCpuMs(process.pid)
  const end = Date.now() + 1000
  while (Date.now() < end) {}
  const after = mainThreadCpuMs(process.pid)
  console.log(
    JSON.stringify({ before, after, burnedMs: after - before, processes: listProcesses().length })
  )
}
