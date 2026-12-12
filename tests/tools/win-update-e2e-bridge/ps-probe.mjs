import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

export function runPowerShellVerifierProbe(proxyUrl) {
  if (process.platform !== 'win32') {
    return
  }
  const probeDir = mkdtempSync(path.join(tmpdir(), 'orca-ps-probe-'))
  const fakeHome = path.join(probeDir, 'home')
  mkdirSync(fakeHome, { recursive: true })
  const run = (label, cmd, args, opts) => {
    const t0 = Date.now()
    try {
      const out = execFileSync(cmd, args, { encoding: 'utf8', ...opts }).trim()
      console.log(`[ps-probe] ${label}: OK (${Date.now() - t0}ms) out=${out.slice(0, 140)}`)
    } catch (err) {
      console.log(
        `[ps-probe] ${label}: ERR (${Date.now() - t0}ms) code=${err.code} msg=${String(err.message).slice(0, 160)}`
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
  run('where-ps', 'where.exe', ['powershell.exe'], { timeout: 5_000 })
  run(
    'explorer',
    'powershell.exe',
    [
      '-NoProfile',
      '-Command',
      '(Get-Process explorer -EA SilentlyContinue | Measure-Object).Count'
    ],
    { timeout: 10_000 }
  )
  run('eu-default', euExec, euArgs, { shell: true, timeout: 12_000, windowsHide: true })
  run('eu-fakehome', euExec, euArgs, {
    shell: true,
    timeout: 12_000,
    windowsHide: true,
    env: { ...process.env, HOME: fakeHome, USERPROFILE: fakeHome }
  })
  run('eu-proxy', euExec, euArgs, {
    shell: true,
    timeout: 12_000,
    windowsHide: true,
    env: {
      ...process.env,
      HOME: fakeHome,
      USERPROFILE: fakeHome,
      HTTP_PROXY: proxyUrl,
      HTTPS_PROXY: proxyUrl,
      NO_PROXY: 'localhost,127.0.0.1'
    }
  })
  run('eu-no-chcp', 'set "PSModulePath=" & powershell.exe', euArgs, {
    shell: true,
    timeout: 12_000,
    windowsHide: true
  })
  run(
    'eu-auth-sig',
    euExec,
    [
      '-NoProfile',
      '-NonInteractive',
      '-InputFormat',
      'None',
      '-Command',
      `"Get-AuthenticodeSignature -LiteralPath '${process.execPath}' | ConvertTo-Json -Compress"`
    ],
    {
      shell: true,
      timeout: 20_000,
      windowsHide: true,
      env: {
        ...process.env,
        HOME: fakeHome,
        USERPROFILE: fakeHome,
        HTTP_PROXY: proxyUrl,
        HTTPS_PROXY: proxyUrl
      }
    }
  )
  rmSync(probeDir, { recursive: true, force: true })
}
