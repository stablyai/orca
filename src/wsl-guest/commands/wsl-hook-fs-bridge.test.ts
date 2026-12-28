// POSIX guest paths cannot resolve Windows temp roots; run this Linux-only bridge suite off Windows.
import {
  existsSync,
  lstatSync,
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
import { PluginOverlayManager } from '../plugins/overlays/plugin-overlay'
import { getPiAgentStatusExtensionSource } from '../../main/pi/managed-extensions/agent-status/agent-status-extension-source'
import { createWslHookSftpAdapter } from '../../main/agent-hooks/wsl-relay/wsl-hook-fs-adapter'
import { mkdirpRemote } from '../../main/agent-hooks/installation/remote/hook-sftp-operations'
import { writeTextFileRemoteAtomic } from '../../main/agent-hooks/installation/remote/hook-text-files-remote'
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

  it('refreshes a WSL extension on reconnect without reviving a deletion or clobbering another writer', async () => {
    const overlay = new PluginOverlayManager({ homeDir: home })
    const source = getPiAgentStatusExtensionSource('omp')
    overlay.setSources({ ompExtensionSource: source.replace('\n', '\n// old copy\n') })
    overlay.materializePi('fixture', undefined, 'omp')
    const path = posix.join(home, '.omp/agent/extensions/orca-agent-status.ts')
    const previous = overlay.installedWslPlugins('fixture').omp
    const refresh = () =>
      overlay.refreshInstalledWslPlugin('fixture', { agent: 'omp', previous, source })
    const installed = readFileSync(path, 'utf8')
    writeFileSync(path, installed.replace('old copy', 'other writer'))
    expect(await refresh()).toBe(false)
    expect(readFileSync(path, 'utf8')).toContain('other writer')
    rmSync(path)
    expect(await refresh()).toBe(false)
    expect(existsSync(path)).toBe(false)
    writeFileSync(path, installed)
    expect(await refresh()).toBe(true)
    const current = readFileSync(path, 'utf8')
    expect(current).not.toContain('old copy')
    expect(overlay.installedWslPlugins('fixture')).toHaveProperty('omp')
    writeFileSync(path, current.replace('\nfunction ', '\n// my change\nfunction '))
    expect(overlay.installedWslPlugins('fixture')).toEqual({})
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
})
