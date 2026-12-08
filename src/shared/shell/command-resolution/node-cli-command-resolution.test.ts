import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  findHostProgram,
  resolveAcpLaunchCommand,
  resolveAcpLaunchCommandAsync
} from '../../../main/acp/launch/acp-launch-command'
import { DSH_LAUNCH_SPEC } from '../../../main/dsh/dsh-acp-launch-spec'
import {
  resolveCliCommandAsync,
  withCliCommandLookupPass
} from './node-cli-command-async-resolution'
import {
  getVersionManagerBinPaths,
  resolveCliCommand,
  resolveCliCommands
} from './node-cli-command-resolution'
import { readWindowsAppDataEnv, windowsRoamingNpmDirectories } from './windows-roaming-npm-dirs'

function createTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix))
}

function writeCmdShim(directory: string, commandName: string): string {
  mkdirSync(directory, { recursive: true })
  const shimPath = join(directory, `${commandName}.cmd`)
  writeFileSync(shimPath, '@echo off\r\n')
  return shimPath
}

describe('readWindowsAppDataEnv', () => {
  it('reads APPDATA case-insensitively and allows explicit null opt-out', () => {
    expect(readWindowsAppDataEnv(undefined, { AppData: 'D:\\Roaming' })).toBe('D:\\Roaming')
    expect(readWindowsAppDataEnv(undefined, { APPDATA: 'E:\\Roaming' })).toBe('E:\\Roaming')
    expect(readWindowsAppDataEnv(null, { APPDATA: 'E:\\Roaming' })).toBeNull()
    expect(readWindowsAppDataEnv('F:\\Custom', { APPDATA: 'E:\\Roaming' })).toBe('F:\\Custom')
  })
})

describe('windowsRoamingNpmDirectories', () => {
  it('orders redirected APPDATA\\npm ahead of home AppData\\Roaming\\npm', () => {
    expect(windowsRoamingNpmDirectories('C:\\Users\\Alice', 'D:\\Redirected\\Roaming')).toEqual([
      'D:\\Redirected\\Roaming\\npm',
      'C:\\Users\\Alice\\AppData\\Roaming\\npm'
    ])
  })

  it('deduplicates equivalent directories across case, slashes, and trailing separators', () => {
    expect(
      windowsRoamingNpmDirectories('c:\\users\\alice', 'C:/Users/Alice/AppData/Roaming/')
    ).toEqual(['C:\\Users\\Alice\\AppData\\Roaming\\npm'])
  })

  it('supports UNC APPDATA shares and deduplicates normalized UNC paths', () => {
    expect(
      windowsRoamingNpmDirectories('//server/home/alice', '//SERVER/home/alice/AppData/Roaming/')
    ).toEqual(['\\\\SERVER\\home\\alice\\AppData\\Roaming\\npm'])

    expect(
      windowsRoamingNpmDirectories('C:\\Users\\Alice', '//fileserver/profiles/Alice/AppData')
    ).toEqual([
      '\\\\fileserver\\profiles\\Alice\\AppData\\npm',
      'C:\\Users\\Alice\\AppData\\Roaming\\npm'
    ])
  })

  it('rejects blank, relative, drive-relative, and current-drive-rooted paths', () => {
    expect(windowsRoamingNpmDirectories('C:\\Users\\Alice', '   ')).toEqual([
      'C:\\Users\\Alice\\AppData\\Roaming\\npm'
    ])
    expect(windowsRoamingNpmDirectories('C:\\Users\\Alice', 'AppData\\Roaming')).toEqual([
      'C:\\Users\\Alice\\AppData\\Roaming\\npm'
    ])
    expect(windowsRoamingNpmDirectories('C:\\Users\\Alice', 'D:Roaming')).toEqual([
      'C:\\Users\\Alice\\AppData\\Roaming\\npm'
    ])
    expect(windowsRoamingNpmDirectories('/Users/Alice', '\\shared\\Roaming')).toEqual([])
    expect(windowsRoamingNpmDirectories('C:\\Users\\Alice', '\\\\.\\pipe')).toEqual([
      'C:\\Users\\Alice\\AppData\\Roaming\\npm'
    ])
    expect(windowsRoamingNpmDirectories('C:\\Users\\Alice', '\\\\?\\C:\\Roaming')).toEqual([
      'C:\\Users\\Alice\\AppData\\Roaming\\npm'
    ])
    expect(windowsRoamingNpmDirectories('C:Users', '   ')).toEqual([])
    expect(windowsRoamingNpmDirectories('', null)).toEqual([])
  })

  it('keeps global npm shims out of getVersionManagerBinPaths so desktop installs keep PATH precedence', () => {
    const binPaths = getVersionManagerBinPaths({
      platform: 'win32',
      homePath: 'C:\\Users\\Alice',
      appDataEnv: 'D:\\Redirected\\Roaming'
    })
    expect(binPaths).not.toContain('D:\\Redirected\\Roaming\\npm')
    expect(binPaths).not.toContain('C:\\Users\\Alice\\AppData\\Roaming\\npm')
  })
})

describe.runIf(process.platform === 'win32')('Windows redirected APPDATA npm resolution', () => {
  it('resolves redirected APPDATA\\npm shims in single, batch, and async lookups ahead of home fallback', async () => {
    const root = createTempDir('orca-appdata-npm-')
    try {
      const homePath = join(root, 'Users', 'Alice')
      const redirectedAppData = join(root, 'Redirected', 'Roaming')
      const redirectedShim = writeCmdShim(join(redirectedAppData, 'npm'), 'custom-agent')
      writeCmdShim(join(homePath, 'AppData', 'Roaming', 'npm'), 'custom-agent')
      const fallbackOnlyShim = writeCmdShim(join(homePath, 'AppData', 'Roaming', 'npm'), 'fallback')

      expect(
        resolveCliCommand('custom-agent', {
          pathEnv: '',
          homePath,
          appDataEnv: redirectedAppData
        })
      ).toBe(redirectedShim)

      expect(
        resolveCliCommands(['custom-agent', 'fallback'], {
          pathEnv: '',
          homePath,
          appDataEnv: redirectedAppData,
          skipPathSearch: true
        })
      ).toEqual(
        new Map([
          ['custom-agent', redirectedShim],
          ['fallback', fallbackOnlyShim]
        ])
      )

      vi.stubEnv('APPDATA', redirectedAppData)
      try {
        await expect(
          resolveCliCommandAsync('custom-agent', {
            pathEnv: '',
            homePath
          })
        ).resolves.toBe(redirectedShim)
      } finally {
        vi.unstubAllEnvs()
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('keeps async pass-scoped lookup entries separated across explicit and implicit APPDATA mutations', async () => {
    const root = createTempDir('orca-appdata-pass-')
    try {
      const homePath = join(root, 'Users', 'Alice')
      mkdirSync(join(homePath, '.nvm', 'versions', 'node'), { recursive: true })
      const appDataA = join(root, 'RoamingA')
      const appDataB = join(root, 'RoamingB')
      const shimA = writeCmdShim(join(appDataA, 'npm'), 'shared-agent')
      const shimB = writeCmdShim(join(appDataB, 'npm'), 'shared-agent')

      await withCliCommandLookupPass(async () => {
        const [first, second] = await Promise.all([
          resolveCliCommandAsync('shared-agent', {
            pathEnv: '',
            homePath,
            appDataEnv: appDataA
          }),
          resolveCliCommandAsync('shared-agent', {
            pathEnv: '',
            homePath,
            appDataEnv: appDataB
          })
        ])
        expect(first).toBe(shimA)
        expect(second).toBe(shimB)
      })

      vi.stubEnv('APPDATA', appDataA)
      try {
        await withCliCommandLookupPass(async () => {
          const pendingA = resolveCliCommandAsync('shared-agent', {
            pathEnv: '',
            homePath
          })
          // Mutate APPDATA mid-lookup to prove key computation and generator share one snapshot.
          vi.stubEnv('APPDATA', appDataB)
          expect(await pendingA).toBe(shimA)

          vi.stubEnv('APPDATA', appDataA)
          expect(await resolveCliCommandAsync('shared-agent', { pathEnv: '', homePath })).toBe(
            shimA
          )
          vi.stubEnv('APPDATA', appDataB)
          expect(await resolveCliCommandAsync('shared-agent', { pathEnv: '', homePath })).toBe(
            shimB
          )
        })
      } finally {
        vi.unstubAllEnvs()
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('prefers desktop DSH install over redirected APPDATA\\npm and isolates stripped env from host npm/fnm', async () => {
    const root = createTempDir('orca-acp-appdata-')
    try {
      const homePath = join(root, 'Users', 'Alice')
      const localAppData = join(root, 'Local')
      const programFiles = join(root, 'ProgramFiles')
      const redirectedAppData = join(root, 'Redirected', 'Roaming')
      const processAppData = join(root, 'HostProcess', 'Roaming')
      const desktopDsh = writeCmdShim(
        join(localAppData, 'Programs', 'DeepSeek Harness', 'resources', 'runtime', 'cli', 'bin'),
        'dsh'
      )
      const redirectedDsh = writeCmdShim(join(redirectedAppData, 'npm'), 'dsh')
      writeCmdShim(join(processAppData, 'npm'), 'dsh')
      writeCmdShim(join(processAppData, 'fnm', 'aliases', 'default'), 'dsh')

      const desktopWin = resolveAcpLaunchCommand(
        DSH_LAUNCH_SPEC,
        {
          PATH: '',
          USERPROFILE: homePath,
          LOCALAPPDATA: localAppData,
          ProgramFiles: programFiles,
          AppData: redirectedAppData
        },
        { dataDirectory: null }
      )
      expect(desktopWin.command).toBe(desktopDsh)

      const noDesktopLocalAppData = join(root, 'EmptyLocal')
      const syncResolved = resolveAcpLaunchCommand(
        DSH_LAUNCH_SPEC,
        {
          PATH: '',
          USERPROFILE: homePath,
          LOCALAPPDATA: noDesktopLocalAppData,
          ProgramFiles: programFiles,
          AppData: redirectedAppData
        },
        { dataDirectory: null }
      )
      expect(syncResolved.command).toBe(redirectedDsh)

      const asyncResolved = await resolveAcpLaunchCommandAsync(
        DSH_LAUNCH_SPEC,
        {
          PATH: '',
          USERPROFILE: homePath,
          LOCALAPPDATA: noDesktopLocalAppData,
          ProgramFiles: programFiles,
          APPDATA: redirectedAppData
        },
        { dataDirectory: null }
      )
      expect(asyncResolved.command).toBe(redirectedDsh)

      await expect(
        findHostProgram(
          'dsh',
          {
            PATH: '',
            USERPROFILE: homePath,
            AppData: redirectedAppData
          },
          [],
          { isWslGuest: false, guestWindowsDriveMounts: [] }
        )
      ).resolves.toBe(redirectedDsh)

      vi.stubEnv('APPDATA', processAppData)
      vi.stubEnv('FNM_DIR', '')
      try {
        expect(
          resolveCliCommand('dsh', {
            pathEnv: '',
            homePath,
            appDataEnv: null
          })
        ).toBe('dsh')

        const isolatedSync = resolveAcpLaunchCommand(
          DSH_LAUNCH_SPEC,
          {
            PATH: '',
            USERPROFILE: homePath,
            LOCALAPPDATA: noDesktopLocalAppData,
            ProgramFiles: programFiles
          },
          { dataDirectory: null }
        )
        expect(isolatedSync.command).toBe('dsh')

        const isolatedAsync = await resolveAcpLaunchCommandAsync(
          DSH_LAUNCH_SPEC,
          {
            PATH: '',
            USERPROFILE: homePath,
            LOCALAPPDATA: noDesktopLocalAppData,
            ProgramFiles: programFiles
          },
          { dataDirectory: null }
        )
        expect(isolatedAsync.command).toBe('dsh')

        await expect(
          findHostProgram(
            'dsh',
            {
              PATH: '',
              USERPROFILE: homePath
            },
            [],
            { isWslGuest: false, guestWindowsDriveMounts: [] }
          )
        ).resolves.toBeNull()
      } finally {
        vi.unstubAllEnvs()
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
