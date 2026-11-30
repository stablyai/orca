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
        .split('')
        .map((ch) => (ch < ' ' ? ' ' : ch)) // Windows PowerShell leaves some control bytes in command lines unescaped
        .join('')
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
  return execFileSync('ps', ['-axww', '-o', 'pid=,ppid=,rss=,time=,command='], {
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
      args: comm,
      startedAtMs: 0
    }))
}

/** Windows: the thread that owns a window handle (Electron's UI thread owns its BrowserWindows). */
export function windowThreadId(hwnd) {
  const text = powershell(
    `Add-Type -Namespace OffmainRig -Name User32 -MemberDefinition '[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(System.IntPtr h, out uint p);'; $p = 0; [OffmainRig.User32]::GetWindowThreadProcessId([System.IntPtr]${BigInt(hwnd)}, [ref]$p)`
  )
  const id = Number(text.trim())
  return Number.isInteger(id) && id > 0 ? id : null
}

/**
 * Main thread only: user + system ms; null if unreadable. macOS: the first thread. Windows: the given thread id
 * (Electron's UI thread, see windowThreadId), else the oldest thread, which is right for plain Node.
 */
export function mainThreadCpuMs(pid, threadId = null) {
  try {
    if (process.platform === 'win32') {
      const pick = threadId
        ? `Where-Object { $_.Id -eq ${Number(threadId)} }`
        : 'Sort-Object StartTime | Select-Object -First 1'
      const text = powershell(
        `(Get-Process -Id ${Number(pid)}).Threads | ${pick} | ForEach-Object { $_.TotalProcessorTime.TotalMilliseconds }`
      )
      const value = Number(text.trim())
      return text.trim() === '' || !Number.isFinite(value) ? null : value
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
