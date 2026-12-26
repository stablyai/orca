// POSIX guest paths cannot resolve Windows temp roots; run this Linux-only bridge suite off Windows.
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  promises as fsPromises,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { posix } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { registerWslHookFsHandlers } from './wsl-hook-fs-bridge'
import { createWslHookSftpAdapter } from '../../main/agent-hooks/wsl-relay/wsl-hook-fs-adapter'
import {
  mkdirpRemote,
  renamePlain
} from '../../main/agent-hooks/installation/remote/hook-sftp-operations'
import { writeTextFileRemoteAtomic } from '../../main/agent-hooks/installation/remote/hook-text-files-remote'
import { antigravityHookService } from '../../main/antigravity/hooks/hook-service'
import { claudeHookService } from '../../main/claude/hook-service'
import type { SshChannelMultiplexer } from '../../main/ssh/protocol/ssh-channel-multiplexer'
import type { MethodHandler } from '../transport/connection/inbound-requests'
import type { RelayDispatcher } from '../transport/publication/dispatcher'
import {
  WSL_HOOK_FS_METHODS,
  type WslFsResult
} from '../../shared/agent-hook-listener/transport/wsl-hook-relay-contract'

function assertWslFsResult<T extends object>(value: unknown): asserts value is WslFsResult<T> {
  if (typeof value !== 'object' || value === null || !('ok' in value)) {
    throw new Error('handler did not return a WslFsResult')
  }
}

describe.skipIf(process.platform === 'win32')('registerWslHookFsHandlers (WSL fs bridge)', () => {
  let home: string
  let handlers: Map<string, MethodHandler>

  const call = async <T extends object = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {}
  ): Promise<WslFsResult<T>> => {
    const handler = handlers.get(method)
    if (!handler) {
      throw new Error(`no handler registered for ${method}`)
    }
    const result = await handler(params)
    assertWslFsResult<T>(result)
    return result
  }

  const createBridgeSftp = (
    root: string,
    intercept?: (
      method: string,
      params: Record<string, unknown>,
      next: () => Promise<WslFsResult>
    ) => Promise<WslFsResult>
  ) => {
    const localHandlers = new Map<string, MethodHandler>()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: registration only calls onRequest.
    const dispatcher = {
      onRequest: (method: string, handler: MethodHandler) => {
        localHandlers.set(method, handler)
      }
    } as unknown as RelayDispatcher
    registerWslHookFsHandlers(dispatcher, root)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the adapter only calls request.
    return createWslHookSftpAdapter({
      request: async (method: string, params: Record<string, unknown>) => {
        const next = async (): Promise<WslFsResult> => {
          const handler = localHandlers.get(method)
          if (!handler) {
            throw new Error(`no handler registered for ${method}`)
          }
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every wslfs handler returns a WslFsResult.
          return (await handler(params)) as WslFsResult
        }
        return intercept ? await intercept(method, params, next) : await next()
      }
    } as unknown as SshChannelMultiplexer)
  }

  beforeEach(() => {
    home = realpathSync(mkdtempSync(posix.join(tmpdir(), 'wsl-fs-home-')))
    handlers = new Map<string, MethodHandler>()
    // Registration needs only onRequest; capture handlers without starting a real dispatcher.
    const dispatcher = {
      onRequest: (method: string, handler: MethodHandler) => {
        handlers.set(method, handler)
      }
    } as unknown as RelayDispatcher
    registerWslHookFsHandlers(dispatcher, home, () => ({ fallbackPort: 4321 }))
  })

  afterEach(() => {
    rmSync(home, { recursive: true, force: true })
  })

  it('refuses a `..` traversal that escapes home', async () => {
    const result = await call(WSL_HOOK_FS_METHODS.writeFile, {
      path: `${home}/../escape.txt`,
      content: 'x'
    })
    expect(result).toMatchObject({ ok: false, errno: 'EACCES' })
  })

  it('refuses a sibling dir that shares home as a string prefix', async () => {
    // `${home}-evil/x` starts with homeRoot but not with `${homeRoot}/`.
    const result = await call(WSL_HOOK_FS_METHODS.writeFile, {
      path: `${home}-evil/x.txt`,
      content: 'x'
    })
    expect(result).toMatchObject({ ok: false, errno: 'EACCES' })
  })

  it('refuses rename crossing the home boundary in either direction', async () => {
    const inside = posix.join(home, 'src.txt')
    await call(WSL_HOOK_FS_METHODS.writeFile, { path: inside, content: 'x' })
    const outbound = await call(WSL_HOOK_FS_METHODS.rename, {
      src: inside,
      dst: '/etc/orca-evil.txt'
    })
    expect(outbound).toMatchObject({ ok: false, errno: 'EACCES' })
    const inbound = await call(WSL_HOOK_FS_METHODS.rename, {
      src: '/etc/passwd',
      dst: posix.join(home, 'stolen.txt')
    })
    expect(inbound).toMatchObject({ ok: false, errno: 'EACCES' })
  })

  it('refuses mkdir outside home and creates a dir inside home', async () => {
    const outside = await call(WSL_HOOK_FS_METHODS.mkdir, { path: '/etc/orca-evil-dir' })
    expect(outside).toMatchObject({ ok: false, errno: 'EACCES' })
    const dir = posix.join(home, 'newdir')
    const inside = await call(WSL_HOOK_FS_METHODS.mkdir, { path: dir })
    expect(inside.ok).toBe(true)
    expect(statSync(dir).isDirectory()).toBe(true)
  })

  it('writes through a link that stays in home, and leaves a file Windows may share alone', async () => {
    const outside = realpathSync(mkdtempSync(posix.join(tmpdir(), 'wsl-fs-windows-home-')))
    try {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the adapter only calls request.
      const sftp = createWslHookSftpAdapter({
        request: (method: string, params: Record<string, unknown>) => call(method, params)
      } as unknown as SshChannelMultiplexer)
      const dotfile = posix.join(home, 'dotfile.json')
      const windowsFile = posix.join(outside, 'settings.json')
      const dotfileLink = posix.join(home, 'linked-dotfile.json')
      const windowsLink = posix.join(home, 'linked-windows.json')
      writeFileSync(dotfile, 'old')
      writeFileSync(windowsFile, 'windows hooks')
      symlinkSync(dotfile, dotfileLink)
      symlinkSync(windowsFile, windowsLink)

      await writeTextFileRemoteAtomic(sftp, dotfileLink, 'wsl hooks')
      await writeTextFileRemoteAtomic(sftp, windowsLink, 'wsl hooks')

      expect(lstatSync(dotfileLink).isSymbolicLink()).toBe(true)
      expect(readFileSync(dotfile, 'utf8')).toBe('wsl hooks')
      expect(readFileSync(windowsLink, 'utf8')).toBe('wsl hooks')
      expect(readFileSync(windowsFile, 'utf8')).toBe('windows hooks')
      expect(readdirSync(outside)).toEqual(['settings.json'])
    } finally {
      rmSync(outside, { recursive: true, force: true })
    }
  })

  it('creates a missing nested hook path via mkdirpRemote while keeping parent mkdir and sibling stat blocked', async () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the adapter only calls request.
    const sftp = createWslHookSftpAdapter({
      request: (method: string, params: Record<string, unknown>) => call(method, params)
    } as unknown as SshChannelMultiplexer)
    const hookDir = posix.join(home, '.orca', 'agent-hooks')

    await mkdirpRemote(sftp, hookDir)
    expect(statSync(hookDir).isDirectory()).toBe(true)

    const hookFile = posix.join(hookDir, 'hook.sh')
    await call(WSL_HOOK_FS_METHODS.writeFile, { path: hookFile, content: '#!/bin/sh\n' })
    const fileStats = await new Promise<{ mode: number; isDirectory: () => boolean }>(
      (resolve, reject) => {
        sftp.stat(hookFile, (err, stats) => (err ? reject(err) : resolve(stats)))
      }
    )
    expect(fileStats.isDirectory()).toBe(false)

    const parentMkdir = await call(WSL_HOOK_FS_METHODS.mkdir, { path: posix.dirname(home) })
    expect(parentMkdir).toMatchObject({ ok: false, errno: 'EACCES' })

    const siblingStat = await call(WSL_HOOK_FS_METHODS.stat, { path: `${home}-sibling` })
    expect(siblingStat).toMatchObject({ ok: false, errno: 'EACCES' })
  })

  it('refuses no-overwrite rename crossing the home boundary in either direction', async () => {
    const inside = posix.join(home, 'src.txt')
    await call(WSL_HOOK_FS_METHODS.writeFile, { path: inside, content: 'x' })
    const outbound = await call(WSL_HOOK_FS_METHODS.rename, {
      src: inside,
      dst: '/etc/orca-evil.txt',
      overwrite: false
    })
    expect(outbound).toMatchObject({ ok: false, errno: 'EACCES' })
    const inbound = await call(WSL_HOOK_FS_METHODS.rename, {
      src: '/etc/passwd',
      dst: posix.join(home, 'stolen.txt'),
      overwrite: false
    })
    expect(inbound).toMatchObject({ ok: false, errno: 'EACCES' })
  })

  it('preserves a concurrent Claude settings save made through an in-home link during script publication', async () => {
    const dotfilesDir = posix.join(home, 'dotfiles')
    const claudeDir = posix.join(home, '.claude')
    mkdirSync(dotfilesDir)
    mkdirSync(claudeDir)
    const dotfile = posix.join(dotfilesDir, 'settings.json')
    const settingsLink = posix.join(claudeDir, 'settings.json')
    writeFileSync(
      dotfile,
      `${JSON.stringify({ keepKey: 'initial', oldKey: 'remove-me' }, null, 2)}\n`
    )
    symlinkSync(dotfile, settingsLink)

    let injected = false
    const sftp = createBridgeSftp(home, async (method, params, next) => {
      if (
        !injected &&
        method === WSL_HOOK_FS_METHODS.writeFile &&
        typeof params.path === 'string' &&
        params.path.includes('/.orca/agent-hooks/')
      ) {
        injected = true
        writeFileSync(
          dotfile,
          `${JSON.stringify(
            {
              keepKey: 'initial',
              newKey: 'saved-during-install',
              hooks: {
                PreToolUse: [{ hooks: [{ type: 'command', command: 'echo user-claude-hook' }] }]
              }
            },
            null,
            2
          )}\n`
        )
      }
      return await next()
    })

    const status = await claudeHookService.installRemote(sftp, home)

    expect(injected).toBe(true)
    expect(status.state).toBe('installed')
    expect(lstatSync(settingsLink).isSymbolicLink()).toBe(true)
    const saved: {
      keepKey?: string
      newKey?: string
      oldKey?: string
      hooks?: { PreToolUse?: unknown[] }
    } = JSON.parse(readFileSync(dotfile, 'utf8'))
    expect(saved.keepKey).toBe('initial')
    expect(saved.newKey).toBe('saved-during-install')
    expect('oldKey' in saved).toBe(false)
    const preToolUse = JSON.stringify(saved.hooks?.PreToolUse ?? [])
    expect(preToolUse).toContain('echo user-claude-hook')
    expect(preToolUse).toContain('claude-hook.sh')
    expect(readdirSync(dotfilesDir)).toEqual(['settings.json'])
  })

  it('keeps the Windows hook wrapper on retry when a competing Claude settings link appears', async () => {
    const claudeDir = posix.join(home, '.claude')
    const windowsDir = posix.join(home, 'automount', 'c', 'Users', 'dev', '.claude')
    mkdirSync(claudeDir)
    mkdirSync(windowsDir, { recursive: true })
    const windowsSettings = posix.join(windowsDir, 'settings.json')
    const settingsLink = posix.join(claudeDir, 'settings.json')
    writeFileSync(
      windowsSettings,
      `${JSON.stringify(
        {
          sharedWithWindows: true,
          hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo windows-user-hook' }] }] }
        },
        null,
        2
      )}\n`
    )

    let injected = false
    const sftp = createBridgeSftp(home, async (method, params, next) => {
      if (
        !injected &&
        method === WSL_HOOK_FS_METHODS.rename &&
        params.dst === settingsLink &&
        params.overwrite === false
      ) {
        injected = true
        symlinkSync(windowsSettings, settingsLink)
      }
      return await next()
    })

    const status = await claudeHookService.installRemote(sftp, home)

    expect(injected).toBe(true)
    expect(status.state).toBe('installed')
    expect(lstatSync(settingsLink).isSymbolicLink()).toBe(true)
    const saved: {
      sharedWithWindows?: boolean
      hooks?: { Stop?: { hooks?: { command?: string }[] }[] }
    } = JSON.parse(readFileSync(windowsSettings, 'utf8'))
    expect(saved.sharedWithWindows).toBe(true)
    const stopCommands = (saved.hooks?.Stop ?? []).flatMap((row) =>
      (row.hooks ?? []).map((hook) => hook.command ?? '')
    )
    expect(stopCommands).toContain('echo windows-user-hook')
    expect(stopCommands.some((command) => command.includes('powershell.exe'))).toBe(true)
    expect(readdirSync(claudeDir)).toEqual(['settings.json'])
    expect(readdirSync(windowsDir)).toEqual(['settings.json'])
  })

  it('stops with an agent error when Claude settings keep changing across all retries', async () => {
    const claudeDir = posix.join(home, '.claude')
    mkdirSync(claudeDir)
    const settingsPath = posix.join(claudeDir, 'settings.json')
    writeFileSync(settingsPath, '{"rev":0}\n')

    let rev = 0
    const sftp = createBridgeSftp(home, async (method, params, next) => {
      if (
        method === WSL_HOOK_FS_METHODS.writeFile &&
        typeof params.path === 'string' &&
        params.path.startsWith(`${claudeDir}/.`) &&
        params.path.endsWith('.tmp')
      ) {
        rev += 1
        writeFileSync(settingsPath, `${JSON.stringify({ rev })}\n`)
      }
      return await next()
    })

    const status = await claudeHookService.installRemote(sftp, home)

    expect(rev).toBe(3)
    expect(status.state).toBe('error')
    expect(JSON.parse(readFileSync(settingsPath, 'utf8'))).toEqual({ rev: 3 })
    expect(readdirSync(claudeDir)).toEqual(['settings.json'])
  })

  it('merges a competing first Antigravity hooks.json without leaving a staging file', async () => {
    const hooksJsonPath = posix.join(home, '.gemini', 'config', 'hooks.json')
    let injected = false
    const sftp = createBridgeSftp(home, async (method, params, next) => {
      if (!injected && method === WSL_HOOK_FS_METHODS.rename && params.dst === hooksJsonPath) {
        injected = true
        writeFileSync(
          hooksJsonPath,
          `${JSON.stringify(
            {
              'user-hooks': {
                Stop: [{ type: 'command', command: 'echo user-antigravity-hook' }]
              }
            },
            null,
            2
          )}\n`
        )
      }
      return await next()
    })

    const status = await antigravityHookService.installRemote(sftp, home)

    expect(injected).toBe(true)
    expect(status.state).toBe('installed')
    const saved: Record<string, unknown> = JSON.parse(readFileSync(hooksJsonPath, 'utf8'))
    expect(saved['user-hooks']).toEqual({
      Stop: [{ type: 'command', command: 'echo user-antigravity-hook' }]
    })
    expect(JSON.stringify(saved['orca-status'])).toContain('antigravity-hook.sh')
    expect(readdirSync(posix.dirname(hooksJsonPath))).toEqual(['hooks.json'])
  })

  it('creates new files and merges competing ones when the filesystem does not support hard links', async () => {
    for (const errno of ['EOPNOTSUPP', 'EPERM'] as const) {
      const linkSpy = vi
        .spyOn(fsPromises, 'link')
        .mockRejectedValue(
          Object.assign(new Error(`${errno}: operation not supported`), { code: errno })
        )
      const freshHome = realpathSync(mkdtempSync(posix.join(tmpdir(), `wsl-fs-no-link-${errno}-`)))
      const raceHome = realpathSync(
        mkdtempSync(posix.join(tmpdir(), `wsl-fs-no-link-race-${errno}-`))
      )
      try {
        const freshHooks = posix.join(freshHome, '.gemini', 'config', 'hooks.json')
        const freshStatus = await antigravityHookService.installRemote(
          createBridgeSftp(freshHome),
          freshHome
        )
        expect(freshStatus.state).toBe('installed')
        const freshSaved: Record<string, unknown> = JSON.parse(readFileSync(freshHooks, 'utf8'))
        expect(JSON.stringify(freshSaved['orca-status'])).toContain('antigravity-hook.sh')
        expect(readdirSync(posix.dirname(freshHooks))).toEqual(['hooks.json'])

        const raceHooks = posix.join(raceHome, '.gemini', 'config', 'hooks.json')
        let injected = false
        const raceSftp = createBridgeSftp(raceHome, async (method, params, next) => {
          if (!injected && method === WSL_HOOK_FS_METHODS.rename && params.dst === raceHooks) {
            injected = true
            writeFileSync(
              raceHooks,
              `${JSON.stringify(
                {
                  'user-hooks': {
                    Stop: [{ type: 'command', command: 'echo user-antigravity-hook' }]
                  }
                },
                null,
                2
              )}\n`
            )
          }
          return await next()
        })
        const raceStatus = await antigravityHookService.installRemote(raceSftp, raceHome)
        expect(injected).toBe(true)
        expect(raceStatus.state).toBe('installed')
        const raceSaved: Record<string, unknown> = JSON.parse(readFileSync(raceHooks, 'utf8'))
        expect(raceSaved['user-hooks']).toEqual({
          Stop: [{ type: 'command', command: 'echo user-antigravity-hook' }]
        })
        expect(JSON.stringify(raceSaved['orca-status'])).toContain('antigravity-hook.sh')
        expect(readdirSync(posix.dirname(raceHooks))).toEqual(['hooks.json'])
      } finally {
        linkSpy.mockRestore()
        rmSync(freshHome, { recursive: true, force: true })
        rmSync(raceHome, { recursive: true, force: true })
      }
    }
  })

  it('reports an error and publishes nothing on ordinary hard-link failures with no competing file', async () => {
    for (const errno of ['EXDEV', 'EBUSY'] as const) {
      const subHome = realpathSync(mkdtempSync(posix.join(tmpdir(), `wsl-fs-link-fail-${errno}-`)))
      const linkSpy = vi
        .spyOn(fsPromises, 'link')
        .mockRejectedValue(Object.assign(new Error(`${errno}: link failed`), { code: errno }))
      try {
        const hooksJsonPath = posix.join(subHome, '.gemini', 'config', 'hooks.json')
        const status = await antigravityHookService.installRemote(
          createBridgeSftp(subHome),
          subHome
        )

        expect(status.state).toBe('error')
        expect(existsSync(hooksJsonPath)).toBe(false)
        expect(readdirSync(posix.dirname(hooksJsonPath))).toEqual([])
      } finally {
        linkSpy.mockRestore()
        rmSync(subHome, { recursive: true, force: true })
      }
    }
  })

  it('merges a competing file that appears as the hard link fails busy', async () => {
    const hooksJsonPath = posix.join(home, '.gemini', 'config', 'hooks.json')
    const userHooks = { Stop: [{ type: 'command', command: 'echo user-antigravity-hook' }] }
    const link = fsPromises.link.bind(fsPromises)
    const linkSpy = vi.spyOn(fsPromises, 'link').mockImplementation(async (src, dst) => {
      if (dst !== hooksJsonPath) {
        return await link(src, dst)
      }
      writeFileSync(hooksJsonPath, JSON.stringify({ 'user-hooks': userHooks }))
      throw Object.assign(new Error('EBUSY: link failed'), { code: 'EBUSY' })
    })
    try {
      const status = await antigravityHookService.installRemote(createBridgeSftp(home), home)

      expect(status.state).toBe('installed')
      const saved: Record<string, unknown> = JSON.parse(readFileSync(hooksJsonPath, 'utf8'))
      expect(saved['user-hooks']).toEqual(userHooks)
      expect(JSON.stringify(saved['orca-status'])).toContain('antigravity-hook.sh')
      expect(readdirSync(posix.dirname(hooksJsonPath))).toEqual(['hooks.json'])
    } finally {
      linkSpy.mockRestore()
    }
  })

  it('keeps a linked settings file when replacing its target fails under a folder named unsupported', async () => {
    const target = posix.join(home, 'unsupported', 'settings.json')
    const settingsLink = posix.join(home, '.claude', 'settings.json')
    mkdirSync(posix.dirname(target))
    mkdirSync(posix.dirname(settingsLink))
    writeFileSync(target, '{"keep":true}\n')
    symlinkSync(target, settingsLink)
    const sftp = createBridgeSftp(home, async (method, params, next) =>
      method === WSL_HOOK_FS_METHODS.rename && params.dst === target && params.overwrite !== false
        ? { ok: false, errno: 'EIO', message: `EIO: i/o error, rename '${target}'` }
        : await next()
    )

    const status = await claudeHookService.installRemote(sftp, home)

    expect(status.state).toBe('error')
    expect(lstatSync(settingsLink).isSymbolicLink()).toBe(true)
    expect(readFileSync(target, 'utf8')).toBe('{"keep":true}\n')
    expect(readdirSync(posix.dirname(target))).toEqual(['settings.json'])
  })

  it('leaves only one name for a newly published file if the connection drops immediately after publish', async () => {
    const hooksJsonPath = posix.join(home, '.gemini', 'config', 'hooks.json')
    let disconnected = false
    const sftp = createBridgeSftp(home, async (method, params, next) => {
      if (disconnected) {
        throw new Error('disconnected')
      }
      const result = await next()
      if (method === WSL_HOOK_FS_METHODS.rename && params.dst === hooksJsonPath) {
        disconnected = true
      }
      return result
    })

    const status = await antigravityHookService.installRemote(sftp, home)

    expect(disconnected).toBe(true)
    expect(status.state).toBe('installed')
    expect(readdirSync(posix.dirname(hooksJsonPath))).toEqual(['hooks.json'])
    expect(statSync(hooksJsonPath).nlink).toBe(1)
  })

  it('never overwrites a competing file when a publish reply times out with unsupported in the error text', async () => {
    const unsupportedHome = realpathSync(
      mkdtempSync(posix.join(tmpdir(), 'wsl-fs-unsupported-home-'))
    )
    try {
      const hooksJsonPath = posix.join(unsupportedHome, '.gemini', 'config', 'hooks.json')
      const competingContent =
        '{"user-hooks":{"Stop":[{"type":"command","command":"echo keep-me"}]}}\n'
      const sftp = createBridgeSftp(unsupportedHome, async (method, params, next) => {
        if (method === WSL_HOOK_FS_METHODS.rename && params.dst === hooksJsonPath) {
          writeFileSync(hooksJsonPath, competingContent)
          throw new Error(`Timed out waiting for SFTP rename ${String(params.src)}`)
        }
        return await next()
      })

      const status = await antigravityHookService.installRemote(sftp, unsupportedHome)

      expect(status.state).toBe('error')
      expect(readFileSync(hooksJsonPath, 'utf8')).toBe(competingContent)
      expect(readdirSync(posix.dirname(hooksJsonPath))).toEqual(['hooks.json'])
    } finally {
      rmSync(unsupportedHome, { recursive: true, force: true })
    }
  })

  it('renames a directory to an absent name through plain rename', async () => {
    const sftp = createBridgeSftp(home)
    const srcDir = posix.join(home, '.claude', 'skills', 'orca-agent-view')
    const dstDir = posix.join(home, '.claude', 'orca-agent-view-retired')
    mkdirSync(srcDir, { recursive: true })
    writeFileSync(posix.join(srcDir, 'marker.json'), '{"ok":true}\n')

    await renamePlain(sftp, srcDir, dstDir)

    expect(existsSync(srcDir)).toBe(false)
    expect(statSync(dstDir).isDirectory()).toBe(true)
    expect(readFileSync(posix.join(dstDir, 'marker.json'), 'utf8')).toBe('{"ok":true}\n')
  })
})
