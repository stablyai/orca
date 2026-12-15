import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as SystemCliInstallDirs from './system-cli-install-dirs'
import {
  firstCodexAppFallback,
  isCodexAppFallback,
  isCodexDesktopAppBinaryPath,
  peekCachedCodexAppBinDirectory,
  resetCodexAppDiscoveryCachesForTests
} from './codex-app-launcher'
import { runCliFsReadsAsync } from './cli-fs-reads'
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
  return (tempDirs.push(dir), dir)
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
  vi.useRealTimers()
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
    const read = (extra: Parameters<typeof readWindowsCodexAppBinDirectoriesAsync>[1]) =>
      readWindowsCodexAppBinDirectoriesAsync(home, { env, regQuery, ...extra })
    expect(await read({ registryReader: { readHkcuKey: () => null } })).toEqual([])
    expect(regCalls).toBe(0)

    const customRoot = `D:\\StoreApps\\WindowsApps\\${PKG_NEW}`
    const registryReader = {
      readHkcuKey: (k: string) =>
        k.endsWith(`Families\\${FAMILY}`)
          ? {}
          : k.endsWith(`Packages\\${PKG_NEW}`)
            ? { PackageRootFolder: { value: customRoot } }
            : null
    }
    expect(await read({ arch: 'x64', registryReader })).toEqual([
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
      expect(await read({ arch: 'x64', registryReader: null })).toContain(
        join(home, 'PF/WindowsApps', PKG_NEW, 'app/resources')
      )

      const pkgRoot = join(home, 'WindowsApps', PKG_NEW)
      writeExe(join(pkgRoot, 'app/Codex.exe'))
      writeExe(join(pkgRoot, 'app/resources/codex.exe'))
      linkAlias(
        join(pkgRoot, 'app/Codex.exe'),
        join(home, 'Local/Microsoft/WindowsApps', FAMILY, 'Codex.exe')
      )
      const before = regCalls
      expect(await read({ registryReader: null })).toEqual([join(pkgRoot, 'app/resources')])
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

  it.skipIf(process.platform === 'win32')(
    're-probes after TTL expiry while retaining last-known cached bin directory',
    async () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(10_000)

      const home = makeTemp()
      const chatGptCodex = join(
        home,
        'Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex'
      )
      const codexAppCodex = join(
        home,
        'Applications/Codex.app/Contents/Resources/codex-cli/bin/codex'
      )
      writeExe(chatGptCodex)
      writeExe(codexAppCodex)

      expect(peekCachedCodexAppBinDirectory('darwin', home)).toBeNull()
      expect(
        await runCliFsReadsAsync(firstCodexAppFallback('codex', 'darwin', home, ['codex']))
      ).toBe(chatGptCodex)
      expect(peekCachedCodexAppBinDirectory('darwin', home)).toBe(dirname(chatGptCodex))

      // Past the 30s TTL: last-known peek still serves without I/O until the next fallback probe
      // refreshes the cache.
      rmSync(chatGptCodex)
      vi.setSystemTime(40_001)
      expect(peekCachedCodexAppBinDirectory('darwin', home)).toBe(dirname(chatGptCodex))
      expect(
        await runCliFsReadsAsync(firstCodexAppFallback('codex', 'darwin', home, ['codex']))
      ).toBe(codexAppCodex)
      expect(peekCachedCodexAppBinDirectory('darwin', home)).toBe(dirname(codexAppCodex))
    }
  )

  it.skipIf(process.platform === 'win32')(
    'warms cached bin directory on fallback lookup without installDirAllowed',
    async () => {
      const home = makeTemp()
      const bundled = join(home, 'Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex')
      writeExe(bundled)
      const expectedDir = dirname(bundled)

      expect(peekCachedCodexAppBinDirectory('darwin', home)).toBeNull()
      const resolved = await resolveCliCommandAsync('codex', {
        platform: 'darwin',
        homePath: home,
        pathEnv: join(home, 'empty-path')
      })
      expect(resolved).toBe(bundled)
      expect(peekCachedCodexAppBinDirectory('darwin', home)).toBe(expectedDir)
    }
  )

  it.skipIf(process.platform === 'win32')(
    'does not poison Windows rediscovery when a sync lookup misses on stale MSIX dirs',
    async () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(10_000)

      const home = makeTemp()
      const oldPkg = join(home, 'WindowsApps', PKG_OLD)
      const oldCodex = join(oldPkg, 'app/resources/codex.exe')
      writeExe(join(oldPkg, 'app/Codex.exe'))
      writeExe(oldCodex)
      const alias = join(home, 'AppData/Local/Microsoft/WindowsApps', FAMILY, 'Codex.exe')
      linkAlias(join(oldPkg, 'app/Codex.exe'), alias)

      // Initial async lookup caches the old MSIX package in windowsDirCache and foundBinCache.
      expect(
        await resolveCliCommandAsync('codex', {
          platform: 'win32',
          homePath: home,
          pathEnv: join(home, 'empty-path')
        })
      ).toBe(oldCodex)

      // Simulate an MSIX update after TTL expiry: old package removed, new package linked.
      rmSync(oldPkg, { recursive: true, force: true })
      const newPkg = join(home, 'WindowsApps', PKG_NEW)
      const newCodex = join(newPkg, 'app/resources/codex.exe')
      writeExe(join(newPkg, 'app/Codex.exe'))
      writeExe(newCodex)
      rmSync(alias)
      linkAlias(join(newPkg, 'app/Codex.exe'), alias)
      vi.setSystemTime(45_000)

      // Sync lookup reads stale last-known dir and misses, but must not cache null over async rediscovery.
      expect(
        resolveCliCommand('codex', {
          platform: 'win32',
          homePath: home,
          pathEnv: join(home, 'empty-path')
        })
      ).toBe('codex')
      expect(peekCachedCodexAppBinDirectory('win32', home)).toBe(dirname(oldCodex))

      // Subsequent async lookup refreshes windowsDirCache and discovers the updated MSIX binary.
      expect(
        await resolveCliCommandAsync('codex', {
          platform: 'win32',
          homePath: home,
          pathEnv: join(home, 'empty-path')
        })
      ).toBe(newCodex)
      expect(peekCachedCodexAppBinDirectory('win32', home)).toBe(dirname(newCodex))
    }
  )
})
