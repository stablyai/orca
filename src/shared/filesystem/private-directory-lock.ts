import { randomUUID } from 'node:crypto'
import { constants, type BigIntStats } from 'node:fs'
import { link, lstat, open, unlink, type FileHandle } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { openDirectory } from '../open-directory'

const { O_CREAT, O_EXCL, O_RDWR, O_RDONLY, O_NOFOLLOW = 0, O_NONBLOCK = 0 } = constants
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const uid = process.getuid ? BigInt(process.getuid()) : null
const sweeps = new Map<string, number>()
const sameFile = (a: BigIntStats, b: BigIntStats) => a.dev === b.dev && a.ino === b.ino
const sameMtime = (a: BigIntStats, b: BigIntStats) => sameFile(a, b) && a.mtimeNs === b.mtimeNs
const codeOf = (e: unknown) => (e instanceof Error && 'code' in e ? e.code : undefined)
const validFile = (s: BigIntStats, max = 1n) =>
  s.isFile() &&
  !s.isSymbolicLink() &&
  s.nlink >= 1n &&
  s.nlink <= max &&
  (uid === null || s.uid === uid)

function readOwner(raw: string, staleMs: number) {
  let token: string | undefined
  try {
    const { pid, createdAt, token: id } = JSON.parse(raw)
    token = typeof id === 'string' && /^[0-9a-f-]{8,64}$/i.test(id) ? id : undefined
    if (!token || !Number.isFinite(createdAt) || !Number.isSafeInteger(pid) || pid <= 0) {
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
    if (!validFile(s, max) || (expected && !sameFile(expected, s))) {
      throw new Error(!validFile(s, max) ? 'Unsafe private lock.' : 'Private lock replaced.')
    }
    return s
  }
  const remove = (id: BigIntStats, max = 1n, p = path) => inspect(id, max, p).then(() => unlink(p))
  const unlinkSame = async (f: BigIntStats, target: string) =>
    (await inspect(f, 1n, target)).mtimeNs === f.mtimeNs ? unlink(target).then(() => true) : false
  async function withDead(
    p: string,
    entry: BigIntStats,
    ms: number,
    max: bigint,
    run: (f: BigIntStats, t?: string) => Promise<boolean>
  ): Promise<boolean> {
    if (entry.size > 512n || Date.now() - Number(entry.mtimeMs) < ms) {
      return false
    }
    await checkParent()
    const reader = await open(p, O_RDONLY | O_NOFOLLOW | O_NONBLOCK)
    try {
      const file = await reader.stat({ bigint: true })
      const ok = validFile(file, max) && sameMtime(entry, file) && file.size <= 512n
      const owner = ok && file.size ? readOwner(await reader.readFile('utf8'), ms) : null
      return ok && !owner?.live ? await run(file, owner?.token) : false
    } finally {
      await reader.close()
    }
  }
  async function sweep(ms: number) {
    const [dir, prefix] = [dirname(path), `${basename(path)}.tmp-`]
    await checkParent()
    const stream = await openDirectory(dir).catch(() => undefined)
    if (!stream) {
      return
    }
    try {
      for (let seen = 0, e = await stream.read(); e && seen < 16; e = await stream.read()) {
        if (e.name.startsWith(prefix) && UUID_RE.test(e.name.slice(prefix.length))) {
          seen++
          const target = join(dir, e.name)
          await inspect(undefined, 1n, target)
            .then((st) => withDead(target, st, ms, 1n, (f) => unlinkSame(f, target)))
            .catch(checkParent)
        }
      }
    } finally {
      await stream.close().catch(() => {})
    }
  }
  return {
    async acquire(staleMs = 10_000) {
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
        const count = (sweeps.get(path) ?? 0) + 1
        if (sweeps.size >= 256 && !sweeps.has(path)) {
          sweeps.clear()
        }
        if (sweeps.set(path, count) && (count === 1 || count % 10 === 0)) {
          await sweep(staleMs)
        }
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
      return withDead(path, entry, staleMs, 2n, async (file, token) => {
        const guard = privateDirectoryLock(`${path}.reclaim`, checkParent)
        const onErr = (e: unknown) =>
          codeOf(e) === 'EEXIST' ? guard.stale(staleMs).then(() => false) : Promise.reject(e)
        if (!(await guard.acquire(staleMs).then(() => true, onErr))) {
          return false
        }
        try {
          const cur = await inspect(undefined, 2n)
          if (!sameMtime(file, cur)) {
            return false
          }
          await unlink(path)
          if (cur.nlink === 2n && token) {
            await remove(file, 1n, `${path}.tmp-${token}`).catch(() => {})
          }
          return true
        } finally {
          await guard.release()
        }
      })
    },
    stat: () => handle.stat(),
    initial: () => ({ mtimeMs: Number(owned.mtimeMs), ino: 0 }),
    refresh: (t: Date) => inspect(owned).then(() => handle.utimes(t, t).then(() => handle.stat())),
    release: () => remove(owned).finally(() => handle.close())
  }
}
