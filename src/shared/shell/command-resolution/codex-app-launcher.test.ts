import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as SystemCliInstallDirs from './system-cli-install-dirs'
import {
  firstCodexAppFallback,
  peekCachedCodexAppBinDirectory,
  readCodexAppBinDirectoriesSync,
  resetCodexAppDiscoveryCachesForTests
} from './codex-app-launcher'
import {
  parseWindowsAppModelFamilySubkeys,
  parseWindowsPackageRootFolder,
  sortWindowsCodexPackageFullNames
} from './windows-codex-msix-parsing'
import { resolveCliCommand } from './node-cli-command-resolution'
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
  it('discovers the nested macOS app CLI', () => {
    const home = '/test-home'
    const binary = `${home}/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex`
    const lookup = firstCodexAppFallback('codex', 'darwin', home, ['codex'])
    let step = lookup.next()
    expect(step.value).toEqual({ kind: 'codex-app-dirs', platform: 'darwin', homePath: home })
    step = lookup.next(readCodexAppBinDirectoriesSync('darwin', home))
    while (!step.done) {
      step = lookup.next(step.value.kind === 'runnable' && step.value.path === binary)
    }
    expect(step.value).toBe(binary)
  })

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
