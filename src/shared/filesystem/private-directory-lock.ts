import { randomUUID } from 'node:crypto'
import { constants, type BigIntStats } from 'node:fs'
import { lstat, open, unlink, type FileHandle } from 'node:fs/promises'

function sameFile(a: BigIntStats, b: BigIntStats) {
  return a.dev === b.dev && a.ino === b.ino
}

const noFollow = constants.O_NOFOLLOW ?? 0

export function privateDirectoryLock(path: string, checkParent: () => Promise<void>) {
  let handle: FileHandle
  let owned: BigIntStats

  async function inspect(expected?: BigIntStats) {
    await checkParent()
    const entry = await lstat(path, { bigint: true })
    const foreign = process.getuid && entry.uid !== BigInt(process.getuid())
    if (!entry.isFile() || entry.nlink !== 1n || foreign) {
      throw new Error('Unsafe private lock.')
    }
    if (expected && !sameFile(expected, entry)) {
      throw new Error('Private lock replaced.')
    }
    return entry
  }
  async function release() {
    try {
      await inspect(owned ?? (await handle.stat({ bigint: true })))
      await unlink(path)
    } finally {
      await handle.close()
    }
  }
  return {
    async acquire() {
      await checkParent()
      const flags = constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | noFollow
      handle = await open(path, flags, 0o600)
      try {
        owned = await inspect(await handle.stat({ bigint: true }))
        const owner = { pid: process.pid, createdAt: Date.now(), token: randomUUID() }
        await handle.writeFile(JSON.stringify(owner))
        owned = await inspect(owned)
      } catch (error) {
        await release()
        throw error
      }
    },
    async stale(staleMs: number): Promise<boolean> {
      const entry = await inspect()
      if (Date.now() - Number(entry.mtimeMs) <= staleMs) {
        return false
      }
      await checkParent()
      const reader = await open(path, constants.O_RDONLY | noFollow | (constants.O_NONBLOCK ?? 0))
      try {
        const file = await reader.stat({ bigint: true })
        if (!sameFile(entry, file) || file.size > 512n || file.mtimeNs !== entry.mtimeNs) {
          return false
        }
        if (file.size) {
          const { pid, createdAt, token } = JSON.parse(await reader.readFile('utf8'))
          const expired = token && Date.now() - createdAt > staleMs
          if (!expired || !Number.isSafeInteger(pid) || pid <= 0) {
            return false
          }
          try {
            process.kill(pid, 0)
            return false
          } catch (error) {
            if (!(error instanceof Error && 'code' in error && error.code === 'ESRCH')) {
              return false
            }
          }
        }
        const guard = privateDirectoryLock(`${path}.reclaim`, checkParent)
        try {
          await guard.acquire()
        } catch (error) {
          if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) {
            throw error
          }
          await guard.stale(staleMs)
          return false
        }
        try {
          const current = await inspect()
          if (!sameFile(file, current) || current.mtimeNs !== file.mtimeNs) {
            return false
          }
          await unlink(path)
          return true
        } finally {
          await guard.release()
        }
      } finally {
        await reader.close()
      }
    },
    stat: () => handle.stat(),
    initial: () => ({ mtimeMs: Number(owned.mtimeMs), ino: 0 }),
    async refresh(now: Date) {
      await inspect(owned)
      await handle.utimes(now, now)
      return handle.stat()
    },
    release
  }
}
