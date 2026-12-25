// Install hook files through guest stdio RPCs instead of spawning wsl.exe per file.
import { promises as fs } from 'node:fs'
import { posix } from 'node:path'

import type { RelayDispatcher } from '../transport/publication/dispatcher'
import { isHardLinkUnsupported } from '../../main/filesystem/hard-link-unsupported-error'
import { hasErrorCode } from '../../shared/errors/errno-code'
import {
  WSL_HOOK_FS_METHODS,
  type WslFsFailure,
  type WslFsResult,
  type WslFsStat
} from '../../shared/agent-hook-listener/transport/wsl-hook-relay-contract'

function failure(err: unknown): WslFsFailure {
  const e = err as NodeJS.ErrnoException
  return { ok: false, errno: e?.code ?? 'EUNKNOWN', message: e?.message ?? String(err) }
}

// OpenSSH process_rename semantics: link+unlink refuses overwriting dst; fall back to lstat+rename only when link is unsupported.
async function renameNoOverwrite(src: string, dst: string): Promise<void> {
  try {
    await fs.link(src, dst)
  } catch (err) {
    if (!isHardLinkUnsupported(err)) {
      throw err
    }
    try {
      await fs.lstat(dst)
    } catch (lstatErr) {
      if (hasErrorCode(lstatErr, 'ENOENT')) {
        await fs.rename(src, dst)
        return
      }
      throw lstatErr
    }
    throw Object.assign(new Error(`EEXIST: file already exists, rename '${src}' -> '${dst}'`), {
      code: 'EEXIST'
    })
  }
  try {
    await fs.unlink(src)
  } catch {
    // Best-effort cleanup; dst is already linked.
  }
}

export function registerWslHookFsHandlers(
  dispatcher: RelayDispatcher,
  home: string,
  // Why: the home request doubles as the connect handshake; link diagnostics
  // (port fallback) ride it so the host can breadcrumb them.
  linkStatus?: () => Record<string, unknown>
): void {
  // Scope host-owned stdio operations lexically to the guest home; symlinks within home are intentionally followed.
  const homeRoot = posix.resolve(home)
  const resolveRaw = (rawPath: unknown): string => {
    if (typeof rawPath !== 'string' || rawPath.length === 0) {
      throw Object.assign(new Error('invalid path'), { code: 'EINVAL' })
    }
    // SFTP semantics: relative paths start at home.
    return posix.resolve(homeRoot, rawPath)
  }
  const scoped = (rawPath: unknown): string => {
    const resolved = resolveRaw(rawPath)
    if (resolved !== homeRoot && !resolved.startsWith(`${homeRoot}/`)) {
      throw Object.assign(new Error(`path outside home: ${resolved}`), { code: 'EACCES' })
    }
    return resolved
  }
  // Allow read-only ancestor probes for installer mkdir-p walks from /; keep all writes home-scoped.
  const scopedProbe = (rawPath: unknown): string => {
    const resolved = resolveRaw(rawPath)
    if (resolved === '/' || homeRoot === resolved || homeRoot.startsWith(`${resolved}/`)) {
      return resolved
    }
    return scoped(rawPath)
  }

  dispatcher.onRequest(
    WSL_HOOK_FS_METHODS.home,
    async (): Promise<WslFsResult<{ home: string }>> => {
      return { ok: true, home: homeRoot, ...linkStatus?.() }
    }
  )

  dispatcher.onRequest(
    WSL_HOOK_FS_METHODS.readFile,
    async (params): Promise<WslFsResult<{ content: string }>> => {
      try {
        const content = await fs.readFile(scoped(params.path), 'utf8')
        return { ok: true, content }
      } catch (err) {
        return failure(err)
      }
    }
  )

  dispatcher.onRequest(WSL_HOOK_FS_METHODS.writeFile, async (params): Promise<WslFsResult> => {
    try {
      const mode = typeof params.mode === 'number' ? params.mode : undefined
      await fs.writeFile(scoped(params.path), String(params.content ?? ''), {
        encoding: 'utf8',
        mode
      })
      return { ok: true }
    } catch (err) {
      return failure(err)
    }
  })

  dispatcher.onRequest(
    WSL_HOOK_FS_METHODS.stat,
    async (params): Promise<WslFsResult<WslFsStat>> => {
      try {
        const stats = await fs.stat(scopedProbe(params.path))
        return { ok: true, mode: stats.mode, uid: stats.uid, gid: stats.gid }
      } catch (err) {
        return failure(err)
      }
    }
  )

  dispatcher.onRequest(
    WSL_HOOK_FS_METHODS.lstat,
    async (params): Promise<WslFsResult<WslFsStat>> => {
      try {
        const stats = await fs.lstat(scoped(params.path))
        return { ok: true, mode: stats.mode, uid: stats.uid, gid: stats.gid }
      } catch (err) {
        return failure(err)
      }
    }
  )

  dispatcher.onRequest(
    WSL_HOOK_FS_METHODS.realpath,
    async (params): Promise<WslFsResult<{ path: string }>> => {
      try {
        return { ok: true, path: await fs.realpath(scoped(params.path)) }
      } catch (err) {
        return failure(err)
      }
    }
  )

  dispatcher.onRequest(WSL_HOOK_FS_METHODS.rename, async (params): Promise<WslFsResult> => {
    try {
      const src = scoped(params.src)
      const dst = scoped(params.dst)
      // Why: overwrite-false matches SFTP plain rename; default POSIX rename overwrites atomically.
      await (params.overwrite === false ? renameNoOverwrite(src, dst) : fs.rename(src, dst))
      return { ok: true }
    } catch (err) {
      return failure(err)
    }
  })

  dispatcher.onRequest(WSL_HOOK_FS_METHODS.unlink, async (params): Promise<WslFsResult> => {
    try {
      await fs.unlink(scoped(params.path))
      return { ok: true }
    } catch (err) {
      return failure(err)
    }
  })

  dispatcher.onRequest(WSL_HOOK_FS_METHODS.chmod, async (params): Promise<WslFsResult> => {
    try {
      await fs.chmod(scoped(params.path), Number(params.mode))
      return { ok: true }
    } catch (err) {
      return failure(err)
    }
  })

  dispatcher.onRequest(
    WSL_HOOK_FS_METHODS.readdir,
    async (params): Promise<WslFsResult<{ entries: { filename: string }[] }>> => {
      try {
        const names = await fs.readdir(scopedProbe(params.path))
        return { ok: true, entries: names.map((filename) => ({ filename })) }
      } catch (err) {
        return failure(err)
      }
    }
  )

  dispatcher.onRequest(WSL_HOOK_FS_METHODS.mkdir, async (params): Promise<WslFsResult> => {
    try {
      await fs.mkdir(scoped(params.path))
      return { ok: true }
    } catch (err) {
      return failure(err)
    }
  })
}
