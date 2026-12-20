import { randomUUID } from 'node:crypto'
import { constants, type BigIntStats } from 'node:fs'
import { lstat, open, unlink, type FileHandle } from 'node:fs/promises'

const noFollow = constants.O_NOFOLLOW ?? 0

export function privateDirectoryLock(path: string, checkParent: () => Promise<void>) {
  let handle: FileHandle
  let owned: BigIntStats

  async function inspect() {
    await checkParent()
    const entry = await lstat(path, { bigint: true })
    if (
      !entry.isFile() ||
      entry.nlink !== 1n ||
      (process.getuid && entry.uid !== BigInt(process.getuid()))
    ) {
      throw new Error('Unsafe private lock.')
    }
    return entry
  }
  function verify(expected: BigIntStats, current: BigIntStats) {
    if (current.dev !== expected.dev || current.ino !== expected.ino) {
      throw new Error('Private lock replaced.')
    }
    return current
  }
  async function release() {
    try {
      verify(owned, await inspect())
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
        owned = await handle.stat({ bigint: true })
        verify(owned, await inspect())
        await handle.writeFile(
          JSON.stringify({ pid: process.pid, createdAt: Date.now(), token: randomUUID() })
        )
        owned = verify(owned, await inspect())
      } catch (error) {
        await release()
        throw error
      }
    },
    async stale(staleMs: number) {
      const entry = await inspect()
      if (Date.now() - Number(entry.mtimeMs) <= staleMs) {
        return false
      }
      await checkParent()
      const reader = await open(path, constants.O_RDONLY | noFollow | (constants.O_NONBLOCK ?? 0))
      try {
        const file = await reader.stat({ bigint: true })
        verify(entry, file)
        if (!file.isFile() || file.size > 512n || file.mtimeNs !== entry.mtimeNs) {
          return false
        }
        if (file.size) {
          const { pid, createdAt, token } = JSON.parse(await reader.readFile('utf8'))
          if (!(
            pid > 0 &&
            Number.isSafeInteger(pid) &&
            token &&
            Date.now() - createdAt > staleMs
          )) {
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
        if (verify(file, await inspect()).mtimeNs !== file.mtimeNs) {
          return false
        }
        await unlink(path)
        return true
      } finally {
        await reader.close()
      }
    },
    stat: () => handle.stat(),
    initial: () => ({ mtimeMs: Number(owned.mtimeMs), ino: 0 }),
    async refresh(now: Date) {
      verify(owned, await inspect())
      await handle.utimes(now, now)
      return handle.stat()
    },
    close: () => handle.close(),
    release
  }
}
