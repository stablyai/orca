// POSIX guest paths cannot resolve Windows temp roots; run this Linux-only bridge suite off Windows.
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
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
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { registerWslHookFsHandlers } from './wsl-hook-fs-bridge'
import { createWslHookSftpAdapter } from '../../main/agent-hooks/wsl-relay/wsl-hook-fs-adapter'
import { mkdirpRemote } from '../../main/agent-hooks/installation/remote/hook-sftp-operations'
import { writeTextFileRemoteAtomic } from '../../main/agent-hooks/installation/remote/hook-text-files-remote'
import { antigravityHookService } from '../../main/antigravity/hook-service'
import { claudeHookService } from '../../main/claude/hook-service'
import type { SshChannelMultiplexer } from '../../main/ssh/protocol/ssh-channel-multiplexer'
import type { MethodHandler, RequestContext } from '../transport/connection/dispatcher-contract'
import type { RelayDispatcher } from '../transport/publication/dispatcher'
import {
  WSL_HOOK_FS_METHODS,
  type WslFsResult
} from '../../shared/agent-hook-listener/transport/wsl-hook-relay-contract'

describe.skipIf(process.platform === 'win32')('registerWslHookFsHandlers (WSL fs bridge)', () => {
  let home: string
  let handlers: Map<string, MethodHandler>
  const context: RequestContext = { clientId: 1, isStale: () => false }

  const call = async <T extends object = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {}
  ): Promise<WslFsResult<T>> => {
    const handler = handlers.get(method)
    if (!handler) {
      throw new Error(`no handler registered for ${method}`)
    }
    return (await handler(params, context)) as WslFsResult<T>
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
          return (await handler(params, context)) as WslFsResult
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

  it('refuses readdir on a non-ancestor dir outside home', async () => {
    const result = await call(WSL_HOOK_FS_METHODS.readdir, { path: '/etc' })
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

  it('refuses link crossing the home boundary in either direction', async () => {
    const inside = posix.join(home, 'src.txt')
    await call(WSL_HOOK_FS_METHODS.writeFile, { path: inside, content: 'x' })
    const outbound = await call(WSL_HOOK_FS_METHODS.link, {
      src: inside,
      dst: '/etc/orca-evil.txt'
    })
    expect(outbound).toMatchObject({ ok: false, errno: 'EACCES' })
    const inbound = await call(WSL_HOOK_FS_METHODS.link, {
      src: '/etc/passwd',
      dst: posix.join(home, 'stolen.txt')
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
    const saved = JSON.parse(readFileSync(dotfile, 'utf8')) as {
      keepKey?: string
      newKey?: string
      oldKey?: string
      hooks?: { PreToolUse?: unknown[] }
    }
    expect(saved.keepKey).toBe('initial')
    expect(saved.newKey).toBe('saved-during-install')
    expect('oldKey' in saved).toBe(false)
    const preToolUse = JSON.stringify(saved.hooks?.PreToolUse ?? [])
    expect(preToolUse).toContain('echo user-claude-hook')
    expect(preToolUse).toContain('claude-hook.sh')
    expect(readdirSync(dotfilesDir)).toEqual(['settings.json'])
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
    expect(status.detail).toContain('kept changing while Orca updated it')
    expect(JSON.parse(readFileSync(settingsPath, 'utf8'))).toEqual({ rev: 3 })
    expect(readdirSync(claudeDir)).toEqual(['settings.json'])
  })

  it('merges a competing first Antigravity hooks.json even when the home path contains unsupported', async () => {
    const unsupportedHome = realpathSync(
      mkdtempSync(posix.join(tmpdir(), 'wsl-fs-unsupported-home-'))
    )
    try {
      const hooksJsonPath = posix.join(unsupportedHome, '.gemini', 'config', 'hooks.json')
      let injected = false
      const sftp = createBridgeSftp(unsupportedHome, async (method, params, next) => {
        if (
          !injected &&
          (method === WSL_HOOK_FS_METHODS.rename || method === WSL_HOOK_FS_METHODS.link) &&
          params.dst === hooksJsonPath
        ) {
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

      const status = await antigravityHookService.installRemote(sftp, unsupportedHome)

      expect(injected).toBe(true)
      expect(status.state).toBe('installed')
      const saved = JSON.parse(readFileSync(hooksJsonPath, 'utf8')) as Record<string, unknown>
      expect(saved['user-hooks']).toEqual({
        Stop: [{ type: 'command', command: 'echo user-antigravity-hook' }]
      })
      expect(JSON.stringify(saved['orca-status'])).toContain('antigravity-hook.sh')
      expect(readdirSync(posix.dirname(hooksJsonPath))).toEqual(['hooks.json'])
    } finally {
      rmSync(unsupportedHome, { recursive: true, force: true })
    }
  })

  it('still installs a new hooks file when the guest filesystem does not support hard links', async () => {
    for (const errno of ['EOPNOTSUPP', 'EPERM'] as const) {
      const subHome = realpathSync(mkdtempSync(posix.join(tmpdir(), `wsl-fs-no-link-${errno}-`)))
      try {
        const hooksJsonPath = posix.join(subHome, '.gemini', 'config', 'hooks.json')
        const sftp = createBridgeSftp(subHome, async (method, params, next) => {
          if (method === WSL_HOOK_FS_METHODS.link && params.dst === hooksJsonPath) {
            return { ok: false, errno, message: `${errno}: operation not supported` }
          }
          return await next()
        })

        const status = await antigravityHookService.installRemote(sftp, subHome)

        expect(status.state).toBe('installed')
        const saved = JSON.parse(readFileSync(hooksJsonPath, 'utf8')) as Record<string, unknown>
        expect(JSON.stringify(saved['orca-status'])).toContain('antigravity-hook.sh')
        expect(readdirSync(posix.dirname(hooksJsonPath))).toEqual(['hooks.json'])
      } finally {
        rmSync(subHome, { recursive: true, force: true })
      }
    }
  })

  it('leaves a competing file intact and reports an error on an ordinary link failure', async () => {
    for (const errno of ['EXDEV', 'EISDIR'] as const) {
      const subHome = realpathSync(mkdtempSync(posix.join(tmpdir(), `wsl-fs-link-fail-${errno}-`)))
      try {
        const hooksJsonPath = posix.join(subHome, '.gemini', 'config', 'hooks.json')
        const competingContent =
          '{"user-hooks":{"Stop":[{"type":"command","command":"echo keep-me"}]}}\n'
        const sftp = createBridgeSftp(subHome, async (method, params, next) => {
          if (method === WSL_HOOK_FS_METHODS.link && params.dst === hooksJsonPath) {
            writeFileSync(hooksJsonPath, competingContent)
            return { ok: false, errno, message: `${errno}: unsupported link failure` }
          }
          return await next()
        })

        const status = await antigravityHookService.installRemote(sftp, subHome)

        expect(status.state).toBe('error')
        expect(readFileSync(hooksJsonPath, 'utf8')).toBe(competingContent)
        expect(readdirSync(posix.dirname(hooksJsonPath))).toEqual(['hooks.json'])
      } finally {
        rmSync(subHome, { recursive: true, force: true })
      }
    }
  })
})
