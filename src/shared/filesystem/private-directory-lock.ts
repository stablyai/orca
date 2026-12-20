import { randomUUID } from 'node:crypto'
import { constants, type BigIntStats } from 'node:fs'
import { link, lstat, open, unlink, type FileHandle } from 'node:fs/promises'

const noFollow = constants.O_NOFOLLOW ?? 0
const createFlags = constants.O_CREAT | constants.O_EXCL | constants.O_RDWR | noFollow
const sameFile = (a: BigIntStats, b: BigIntStats) => a.dev === b.dev && a.ino === b.ino
const codeOf = (e: unknown) => (e instanceof Error && 'code' in e ? e.code : undefined)
function ownerLive(raw: string, staleMs: number) {
  try {
    const { pid, createdAt, token } = JSON.parse(raw)
    const ok = typeof token === 'string' && token && Number.isFinite(createdAt)
    if (!ok || !Number.isSafeInteger(pid) || pid <= 0) {
      return false
    }
    if (Date.now() - createdAt >= staleMs) {
      process.kill(pid, 0)
    }
    return true
  } catch (error) {
    return Boolean(codeOf(error) && codeOf(error) !== 'ESRCH')
  }
}

export function privateDirectoryLock(path: string, checkParent: () => Promise<void>) {
  let handle: FileHandle
  let owned: BigIntStats
  async function inspect(expected?: BigIntStats, maxLinks = 1n, target = path) {
    await checkParent()
    const entry = await lstat(target, { bigint: true })
    const foreign = process.getuid && entry.uid !== BigInt(process.getuid())
    if (!entry.isFile() || entry.nlink < 1n || entry.nlink > maxLinks || foreign) {
      throw new Error('Unsafe private lock.')
    }
    if (expected && !sameFile(expected, entry)) {
      throw new Error('Private lock replaced.')
    }
    return entry
  }
  const remove = (expected: BigIntStats, maxLinks = 1n, target = path) =>
    inspect(expected, maxLinks, target).then(() => unlink(target))
  const release = () => remove(owned).finally(() => handle.close())
  return {
    async acquire() {
      await checkParent()
      const token = randomUUID()
      const tmp = `${path}.tmp-${token}`
      const file = await open(tmp, createFlags, 0o600)
      let info: BigIntStats | undefined
      let linked = false
      try {
        info = await file.stat({ bigint: true })
        await file.writeFile(JSON.stringify({ pid: process.pid, createdAt: Date.now(), token }))
        await checkParent()
        await link(tmp, path)
        linked = true
        await remove(info, 2n, tmp)
        owned = await inspect(info)
        handle = file
      } catch (error) {
        await file.close().catch(() => {})
        const drops = info ? [remove(info, 2n, tmp), ...(linked ? [remove(info, 2n)] : [])] : []
        await Promise.allSettled(drops)
        throw error
      }
    },
    async stale(staleMs: number): Promise<boolean> {
      const entry = await inspect(undefined, 2n)
      if (Date.now() - Number(entry.mtimeMs) < staleMs) {
        return false
      }
      await checkParent()
      const reader = await open(path, constants.O_RDONLY | noFollow | (constants.O_NONBLOCK ?? 0))
      try {
        const file = await reader.stat({ bigint: true })
        const same = sameFile(entry, file) && file.size <= 512n && file.mtimeNs === entry.mtimeNs
        if (!same || (file.size && ownerLive(await reader.readFile('utf8'), staleMs))) {
          return false
        }
        const guard = privateDirectoryLock(`${path}.reclaim`, checkParent)
        try {
          await guard.acquire()
        } catch (error) {
          if (codeOf(error) !== 'EEXIST') {
            throw error
          }
          await guard.stale(staleMs)
          return false
        }
        try {
          const current = await inspect(undefined, 2n)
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
