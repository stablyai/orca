import { execFileSync } from 'node:child_process'

export function runPowerShellVerifierProbe() {
  if (process.platform !== 'win32') {
    return
  }
  const run = (label, cmd, args, opts) => {
    const t0 = Date.now()
    try {
      const out = execFileSync(cmd, args, { encoding: 'utf8', ...opts }).trim()
      console.log(`[ps-probe] ${label}: OK (${Date.now() - t0}ms) out=${out}`)
    } catch (err) {
      console.log(
        `[ps-probe] ${label}: ERR (${Date.now() - t0}ms) code=${err.code} msg=${String(err.message).slice(0, 140)}`
      )
    }
  }
  console.log(`[ps-probe] node env.PSModulePath=${process.env.PSModulePath ?? '<unset>'}`)
  run(
    'hklm-psmod',
    'powershell.exe',
    ['-NoProfile', '-Command', '[Environment]::GetEnvironmentVariable("PSModulePath","Machine")'],
    { timeout: 10_000 }
  )
  run(
    'hkcu-psmod',
    'powershell.exe',
    ['-NoProfile', '-Command', '[Environment]::GetEnvironmentVariable("PSModulePath","User")'],
    { timeout: 10_000 }
  )
  run(
    'cmd-set-psmod-val',
    'set "PSModulePath=" & powershell.exe',
    ['-NoProfile', '-NonInteractive', '-InputFormat', 'None', '-Command', '$env:PSModulePath'],
    { shell: true, timeout: 40_000, windowsHide: true }
  )
  run(
    'cmd-set-noop',
    'set "PSModulePath=" & powershell.exe',
    ['-NoProfile', '-NonInteractive', '-InputFormat', 'None', '-Command', '1+1'],
    { shell: true, timeout: 40_000, windowsHide: true }
  )
  run(
    'dir-counts',
    'powershell.exe',
    [
      '-NoProfile',
      '-Command',
      '$p = [Environment]::GetEnvironmentVariable("PSModulePath","Machine") -split ";"; foreach ($d in $p) { if ($d -and (Test-Path $d)) { $c = (Get-ChildItem $d -ErrorAction SilentlyContinue | Measure-Object).Count; "$d => $c items" } }'
    ],
    { timeout: 15_000 }
  )
  run(
    'direct-deleted-env',
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-InputFormat', 'None', '-Command', 'ConvertTo-Json test'],
    {
      timeout: 40_000,
      windowsHide: true,
      env: Object.fromEntries(
        Object.entries(process.env).filter(([k]) => k.toLowerCase() !== 'psmodulepath')
      )
    }
  )
}
