import { randomUUID } from 'node:crypto'
import { constants, type BigIntStats } from 'node:fs'
import { link, lstat, open, unlink, type FileHandle } from 'node:fs/promises'

const { O_CREAT, O_EXCL, O_RDWR, O_RDONLY, O_NOFOLLOW = 0, O_NONBLOCK = 0 } = constants
const sameFile = (a: BigIntStats, b: BigIntStats) => a.dev === b.dev && a.ino === b.ino
const codeOf = (e: unknown) => (e instanceof Error && 'code' in e ? e.code : undefined)
function readOwner(raw: string, staleMs: number) {
  let token: string | undefined
  try {
    const { pid, createdAt, token: id } = JSON.parse(raw)
    const validId = typeof id === 'string' && id
    token = validId && /^[0-9a-f-]{8,64}$/i.test(id) ? id : undefined
    if (!validId || !Number.isFinite(createdAt) || !Number.isSafeInteger(pid) || pid <= 0) {
      return { live: false, token }
    }
    if (Date.now() - createdAt >= staleMs) {
      process.kill(pid, 0)
    }
    return { live: true }
  } catch (error) {
    return { live: Boolean(codeOf(error) && codeOf(error) !== 'ESRCH'), token }
  }
}
export function privateDirectoryLock(path: string, checkParent: () => Promise<void>) {
  let handle: FileHandle
  let owned: BigIntStats
  async function inspect(expected?: BigIntStats, max = 1n, target = path) {
    await checkParent()
    const s = await lstat(target, { bigint: true })
    const bad = !s.isFile() || s.isSymbolicLink() || s.nlink < 1n || s.nlink > max
    if (bad || (process.getuid && s.uid !== BigInt(process.getuid()))) {
      throw new Error('Unsafe private lock.')
    }
    if (expected && !sameFile(expected, s)) {
      throw new Error('Private lock replaced.')
    }
    return s
  }
  const remove = (id: BigIntStats, max = 1n, p = path) => inspect(id, max, p).then(() => unlink(p))
  return {
    async acquire() {
      await checkParent()
      const token = randomUUID()
      const tmp = `${path}.tmp-${token}`
      const file = await open(tmp, O_CREAT | O_EXCL | O_RDWR | O_NOFOLLOW, 0o600)
      let info: BigIntStats | undefined
      let linked = false
      try {
        info = await file.stat({ bigint: true })
        await file.writeFile(JSON.stringify({ pid: process.pid, createdAt: Date.now(), token }))
        await inspect(info, 1n, tmp)
        await link(tmp, path)
        linked = true
        await remove(info, 2n, tmp)
        owned = await inspect(info)
        handle = file
      } catch (error) {
        const id = info ?? (await file.stat({ bigint: true }).catch(() => undefined))
        await file.close().catch(() => {})
        const targets = linked ? [tmp, path] : [tmp]
        await Promise.allSettled(id ? targets.map((p) => remove(id, linked ? 2n : 1n, p)) : [])
        throw error
      }
    },
    async stale(staleMs: number): Promise<boolean> {
      const entry = await inspect(undefined, 2n)
      if (Date.now() - Number(entry.mtimeMs) < staleMs) {
        return false
      }
      await checkParent()
      const reader = await open(path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK)
      try {
        const file = await reader.stat({ bigint: true })
        const same = sameFile(entry, file) && file.size <= 512n && file.mtimeNs === entry.mtimeNs
        const owner = same && file.size ? readOwner(await reader.readFile('utf8'), staleMs) : null
        if (!same || owner?.live) {
          return false
        }
        const guard = privateDirectoryLock(`${path}.reclaim`, checkParent)
        const onErr = (e: unknown) =>
          codeOf(e) === 'EEXIST' ? guard.stale(staleMs).then(() => false) : Promise.reject(e)
        if (!(await guard.acquire().then(() => true, onErr))) {
          return false
        }
        try {
          const current = await inspect(undefined, 2n)
          if (!sameFile(file, current) || current.mtimeNs !== file.mtimeNs) {
            return false
          }
          await unlink(path)
          if (current.nlink === 2n && owner?.token) {
            await remove(file, 1n, `${path}.tmp-${owner.token}`).catch(() => {})
          }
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
    refresh: (t: Date) => inspect(owned).then(() => handle.utimes(t, t).then(() => handle.stat())),
    release: () => remove(owned).finally(() => handle.close())
  }
}
