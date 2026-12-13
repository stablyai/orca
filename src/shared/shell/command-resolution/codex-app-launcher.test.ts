import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as SystemCliInstallDirs from './system-cli-install-dirs'
import {
  isCodexAppFallback,
  isCodexDesktopAppBinaryPath,
  resetCodexAppDiscoveryCachesForTests
} from './codex-app-launcher'
import { readWindowsCodexAppBinDirectoriesAsync } from './windows-codex-app-dirs'
import {
  parseWindowsAppModelFamilySubkeys,
  parseWindowsPackageRootFolder,
  sortWindowsCodexPackageFullNames
} from './windows-codex-msix-parsing'
import { resolveCliCommand, resolveCliCommands } from './node-cli-command-resolution'
import { resolveCliCommandAsync } from './node-cli-command-async-resolution'

vi.mock('./system-cli-install-dirs', async (importActual) => ({
  ...(await importActual<typeof SystemCliInstallDirs>()),
  getSystemCliInstallDirectories: (_p: NodeJS.Platform, home: string) => [join(home, 'system-bin')]
}))

const FAMILY = 'OpenAI.Codex_2p2nqsd0c76g0'
const PKG_NEW = 'OpenAI.Codex_26.1209.5187.0_x64__2p2nqsd0c76g0'
const PKG_ARM = 'OpenAI.Codex_26.1209.5187.0_arm64__2p2nqsd0c76g0'
const PKG_OLD = 'OpenAI.Codex_26.1201.5187.0_x64__2p2nqsd0c76g0'
const tempDirs: string[] = []
const makeTemp = () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-codex-app-'))
  tempDirs.push(dir)
  return dir
}
const writeExe = (p: string) => {
  mkdirSync(dirname(p), { recursive: true })
  writeFileSync(p, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
}
const linkAlias = (target: string, alias: string) => {
  mkdirSync(dirname(alias), { recursive: true })
  symlinkSync(target, alias)
}

afterEach(() => {
  resetCodexAppDiscoveryCachesForTests()
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('desktop-app Codex discovery', () => {
  it.skipIf(process.platform === 'win32')(
    'prefers PATH and standalone installs over macOS ChatGPT.app / Codex.app and respects installDirAllowed',
    async () => {
      const home = makeTemp()
      const pathEnv = join(home, 'bin')
      const bins = [
        join(pathEnv, 'codex'),
        join(home, '.local/bin/codex'),
        join(home, 'system-bin/codex'),
        join(home, 'Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex'),
        join(home, 'Applications/Codex.app/Contents/Resources/codex-cli/bin/codex'),
        join(home, 'Applications/Codex.app/Contents/Resources/codex')
      ]
      bins.forEach(writeExe)
      const opts = {
        platform: 'darwin' as const,
        homePath: home,
        pathEnv,
        installDirAllowed: (dir: string) => dir.startsWith(home)
      }
      for (const expected of bins.slice(0, 3)) {
        expect(resolveCliCommand('codex', opts)).toBe(expected)
        rmSync(expected)
      }
      expect(resolveCliCommand('codex', opts)).toBe(bins[3])
      expect(await resolveCliCommandAsync('codex', opts)).toBe(bins[3])
      expect(resolveCliCommands(['codex'], { ...opts, skipPathSearch: true }).get('codex')).toBe(
        bins[3]
      )
      expect(resolveCliCommand('codex', { ...opts, installDirAllowed: () => false })).toBe('codex')
      rmSync(bins[3])
      expect(resolveCliCommand('codex', opts)).toBe(bins[4])
      rmSync(bins[4])
      expect(resolveCliCommand('codex', opts)).toBe(bins[5])
    }
  )

  it('parses Windows MSIX subkeys and PackageRootFolder, pinning publisher and rejecting UNC/traversal', () => {
    const base = `HKEY_CURRENT_USER\\...\\Families\\${FAMILY}`
    const parsed = parseWindowsAppModelFamilySubkeys(
      [
        `${base}\\${PKG_OLD}`,
        `${base}\\${PKG_NEW}`,
        `${base}\\${PKG_ARM}`,
        `${base}\\OpenAI.Codex_99.0.0.0_x64__otherpub12345`,
        `${base}\\..\\Evil_1.0.0.0_x64__2p2nqsd0c76g0`,
        `${base}\\${PKG_NEW}\\Nested`
      ].join('\r\n'),
      FAMILY
    )
    expect(sortWindowsCodexPackageFullNames(parsed, 'x64')).toEqual([PKG_NEW, PKG_ARM, PKG_OLD])
    expect(sortWindowsCodexPackageFullNames(parsed, 'arm64')[0]).toBe(PKG_ARM)
    const winRoot = `C:\\Program Files\\WindowsApps\\${PKG_NEW}`
    expect(parseWindowsPackageRootFolder(`  PackageRootFolder REG_SZ ${winRoot}\\`)).toBe(winRoot)
    expect(parseWindowsPackageRootFolder('  PackageRootFolder REG_SZ relative\\path')).toBeNull()
    expect(
      parseWindowsPackageRootFolder('  PackageRootFolder REG_SZ \\\\evil\\share\\Codex')
    ).toBeNull()
  })

  it('skips reg.exe when absent, falls through non-codex aliases to registry, and uses verified aliases', async () => {
    const home = makeTemp()
    const env = { LOCALAPPDATA: join(home, 'Local'), ProgramFiles: join(home, 'PF') }
    let regCalls = 0
    const regQuery = async (args: string[]) => {
      regCalls += 1
      return args[1]?.endsWith(`Families\\${FAMILY}`)
        ? { code: 0, stdout: `HKEY_CURRENT_USER\\...\\Families\\${FAMILY}\\${PKG_NEW}\r\n` }
        : { code: 1, stdout: '' }
    }
    const absent = await readWindowsCodexAppBinDirectoriesAsync(home, {
      env,
      registryReader: { readHkcuKey: () => null },
      regQuery
    })
    expect(absent).toEqual([])
    expect(regCalls).toBe(0)

    const customRoot = `D:\\StoreApps\\WindowsApps\\${PKG_NEW}`
    const reader = {
      readHkcuKey: (k: string) =>
        k.endsWith(`Families\\${FAMILY}`)
          ? {}
          : k.endsWith(`Packages\\${PKG_NEW}`)
            ? { PackageRootFolder: { value: customRoot } }
            : null
    }
    const fromReg = await readWindowsCodexAppBinDirectoriesAsync(home, {
      env,
      arch: 'x64',
      registryReader: reader,
      regQuery
    })
    expect(fromReg).toEqual([
      `${customRoot}\\app\\resources`,
      `${customRoot}\\app\\resources\\codex-cli\\bin`
    ])
    expect(regCalls).toBe(1)

    if (process.platform !== 'win32') {
      const emptyPkg = join(home, 'WindowsApps/OpenAI.ChatGPT-Desktop_26.1.0.0_x64__2p2nqsd0c76g0')
      writeExe(join(emptyPkg, 'app/ChatGPT.exe'))
      linkAlias(
        join(emptyPkg, 'app/ChatGPT.exe'),
        join(home, 'Local/Microsoft/WindowsApps/OpenAI.ChatGPT-Desktop_2p2nqsd0c76g0/ChatGPT.exe')
      )
      const fallback = await readWindowsCodexAppBinDirectoriesAsync(home, {
        env,
        arch: 'x64',
        registryReader: null,
        regQuery
      })
      expect(fallback).toContain(join(home, 'PF/WindowsApps', PKG_NEW, 'app/resources'))

      const pkgRoot = join(home, 'WindowsApps', PKG_NEW)
      writeExe(join(pkgRoot, 'app/Codex.exe'))
      writeExe(join(pkgRoot, 'app/resources/codex.exe'))
      linkAlias(
        join(pkgRoot, 'app/Codex.exe'),
        join(home, 'Local/Microsoft/WindowsApps', FAMILY, 'Codex.exe')
      )
      const before = regCalls
      expect(
        await readWindowsCodexAppBinDirectoriesAsync(home, { env, registryReader: null, regQuery })
      ).toEqual([join(pkgRoot, 'app/resources')])
      expect(regCalls).toBe(before)
    }
  })

  it('classifies desktop-app binaries vs standalone installs and explicit PATH entries', () => {
    const macDir = '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin'
    const winDir = `C:\\Program Files\\WindowsApps\\${PKG_NEW}\\app\\resources`
    expect(isCodexDesktopAppBinaryPath(`${macDir}/codex`)).toBe(true)
    expect(
      isCodexDesktopAppBinaryPath('/Users/a/Applications/Codex.app/Contents/Resources/codex')
    ).toBe(true)
    expect(isCodexDesktopAppBinaryPath(`${winDir}\\codex.exe`)).toBe(true)
    expect(isCodexDesktopAppBinaryPath('/opt/homebrew/bin/codex')).toBe(false)
    expect(isCodexAppFallback(`${macDir}/codex`, '/usr/bin:/bin', 'darwin')).toBe(true)
    expect(isCodexAppFallback(`${macDir}/codex`, `/usr/bin:${macDir}/`, 'darwin')).toBe(false)
    expect(isCodexAppFallback(`${winDir}\\codex.exe`, 'C:\\Windows\\System32', 'win32')).toBe(true)
    expect(isCodexAppFallback(`${winDir}\\codex.exe`, `"${winDir.toLowerCase()}\\"`, 'win32')).toBe(
      false
    )
  })
})
