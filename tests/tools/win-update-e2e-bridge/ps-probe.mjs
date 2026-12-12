import { execFileSync } from 'node:child_process'

export function runPowerShellVerifierProbe() {
  if (process.platform !== 'win32') {
    return
  }
  const run = (label, cmd, args, opts) => {
    const t0 = Date.now()
    try {
      const out = execFileSync(cmd, args, { encoding: 'utf8', ...opts }).trim()
      console.log(`[ps-probe] ${label}: OK (${Date.now() - t0}ms) out=${out.slice(0, 140)}`)
    } catch (err) {
      const stdout = String(err.stdout ?? '')
        .trim()
        .slice(0, 100)
      const stderr = String(err.stderr ?? '')
        .trim()
        .slice(0, 100)
      console.log(
        `[ps-probe] ${label}: ERR (${Date.now() - t0}ms) code=${err.code} status=${err.status} msg=${String(err.message).slice(0, 120)} out=${stdout} err=${stderr}`
      )
    }
  }
  const euExec = 'set "PSModulePath=" & chcp 65001 >NUL & powershell.exe'
  const euArgs = [
    '-NoProfile',
    '-NonInteractive',
    '-InputFormat',
    'None',
    '-Command',
    'ConvertTo-Json test'
  ]
  run(
    'os-ver',
    'powershell.exe',
    [
      '-NoProfile',
      '-Command',
      '"{0} | PS={1} | IsAdmin={2} | Explorer={3}" -f [Environment]::OSVersion.VersionString, $PSVersionTable.PSVersion, ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator), ((Get-Process explorer -EA SilentlyContinue | Select-Object -ExpandProperty SessionId) -join ",")'
    ],
    { timeout: 10_000 }
  )
  run('cmd-echo-hide', 'echo hello', [], { shell: true, windowsHide: true, timeout: 5_000 })
  run('cmd-echo-nohide', 'echo hello', [], { shell: true, windowsHide: false, timeout: 5_000 })
  run('ps-direct-conv', 'powershell.exe', euArgs, { timeout: 10_000, windowsHide: true })
  run('ps-direct-nopsmod', 'powershell.exe', euArgs, {
    timeout: 10_000,
    windowsHide: true,
    env: { ...process.env, PSModulePath: '' }
  })
  run('ps-direct-stdin-ign', 'powershell.exe', euArgs, {
    timeout: 10_000,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PSModulePath: '' }
  })
  run('eu-nohide', euExec, euArgs, { shell: true, timeout: 10_000, windowsHide: false })
  run('eu-stdin-ign', euExec, euArgs, {
    shell: true,
    timeout: 10_000,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe']
  })
  run(
    'eu-no-inputfmt',
    euExec,
    ['-NoProfile', '-NonInteractive', '-Command', 'ConvertTo-Json test'],
    {
      shell: true,
      timeout: 10_000,
      windowsHide: true
    }
  )
  run(
    'cmd-ps-simple',
    'cmd.exe',
    ['/d', '/s', '/c', 'powershell.exe -NoProfile -Command "ConvertTo-Json test"'],
    {
      timeout: 10_000,
      windowsHide: true
    }
  )
  run('cmd-chcp-only', 'chcp 65001 >NUL & echo ok', [], {
    shell: true,
    timeout: 5_000,
    windowsHide: true
  })
  run('ps-30s', euExec, euArgs, { shell: true, timeout: 30_000, windowsHide: true })
}
