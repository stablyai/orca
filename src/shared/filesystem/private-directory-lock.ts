import { randomUUID } from 'node:crypto'
import { constants, type BigIntStats as St } from 'node:fs'
import { link, lstat, open, stat, unlink, type FileHandle } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { openDirectory, type DirectoryHandle } from '../open-directory'

const { O_CREAT, O_EXCL, O_RDWR, O_RDONLY, O_NOFOLLOW = 0, O_NONBLOCK = 0 } = constants
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const TEMP_RE =
  /\.lock(?:\.reclaim)*\.tmp-([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/
const uid = process.getuid ? BigInt(process.getuid()) : null
type Sweep = { count: number; drain: boolean; busy: boolean; cursor?: DirectoryHandle }
type DeadRun = (f: St, t?: string) => Promise<boolean>
const sweeps = new Map<string, Sweep>()
const sameFile = (a: St, b: St) => a.dev === b.dev && a.ino === b.ino
const sameMtime = (a: St, b: St) => sameFile(a, b) && a.mtimeNs === b.mtimeNs
const codeOf = (e: unknown) => (e instanceof Error && 'code' in e ? e.code : undefined)
const ownUid = (s: St) => uid === null || s.uid === uid
const valid = (s: St, m = 1n) =>
  s.isFile() && !s.isSymbolicLink() && s.nlink > 0n && s.nlink <= m && ownUid(s)

function isAlive(pid: number) {
  try {
    return (process.kill(pid, 0), true)
  } catch (e) {
    return Boolean(codeOf(e) && codeOf(e) !== 'ESRCH')
  }
}
function isPrefix(raw: string, exp: string) {
  const m = /^\{"pid":([1-9]\d*)(.*)$/.exec(raw)
  const n = m && /^,"createdAt":(0|[1-9]\d*)(.*)$/.exec(m[2])
  const [t, p] = [n?.[2] ?? '', ',"token":"']
  const ok = p.startsWith(t) || (t.startsWith(p) && `${exp}"}`.startsWith(t.slice(10)))
  return !m ? '{"pid":'.startsWith(raw) : !n ? ',"createdAt":'.startsWith(m[2]) : ok
}
function checkOwner(raw: string, ms: number, exp?: string): { dead: boolean; token?: string } {
  try {
    const o = JSON.parse(raw)
    const { pid, createdAt, token: id } = o && typeof o === 'object' ? o : {}
    const okPid = Number.isSafeInteger(pid) && pid > 0
    if (okPid && ((Number.isFinite(createdAt) && Date.now() - createdAt < ms) || isAlive(pid))) {
      return { dead: false }
    }
    return exp
      ? { dead: okPid && Number.isFinite(createdAt) && id === exp }
      : { dead: true, token: typeof id === 'string' && UUID_RE.test(id) ? id : undefined }
  } catch {
    return { dead: !exp || isPrefix(raw, exp) }
  }
}
function sweepSlot(key: string) {
  const [cur, full] = [sweeps.get(key), !sweeps.has(key) && sweeps.size >= 16]
  const old = full ? sweeps.entries().find(([, v]) => !v.busy) : undefined
  const slot = cur ?? (full && !old ? null : { count: 0, drain: false, busy: false })
  if (!slot || slot.busy || (++slot.count !== 1 && !slot.drain && slot.count % 10 !== 0)) {
    return (slot && (sweeps.delete(key), sweeps.set(key, slot)), null)
  }
  sweeps.delete(cur ? key : (old?.[0] ?? ''))
  return ((slot.busy = true), sweeps.set(key, slot), { slot, evicted: old?.[1].cursor })
}
export function privateDirectoryLock(path: string, checkParent: () => Promise<void>) {
  let [handle, owned]: [FileHandle, St] = [undefined!, undefined!]
  async function inspect(expected?: St, max = 1n, target = path) {
    await checkParent()
    const s = await lstat(target, { bigint: true })
    if (!valid(s, max) || (expected && !sameFile(expected, s))) {
      throw new Error(!valid(s, max) ? 'Unsafe private lock.' : 'Private lock replaced.')
    }
    return s
  }
  const remove = (id: St, max = 1n, p = path) => inspect(id, max, p).then(() => unlink(p))
  const unlinkSame = async (f: St, p: string) =>
    (await inspect(f, 1n, p)).mtimeNs === f.mtimeNs ? unlink(p).then(() => true) : false
  async function withDead(p: string, e: St, ms: number, max: bigint, run: DeadRun, exp?: string) {
    if (e.size > 512n || Date.now() - Number(e.mtimeMs) < ms) {
      return false
    }
    await checkParent()
    const reader = await open(p, O_RDONLY | O_NOFOLLOW | O_NONBLOCK)
    try {
      const f = await reader.stat({ bigint: true })
      const ok = valid(f, max) && sameMtime(e, f) && f.size <= 512n
      const o = ok && f.size ? checkOwner(await reader.readFile('utf8'), ms, exp) : { dead: ok }
      return o.dead ? await run(f, o.token) : false
    } finally {
      await reader.close()
    }
  }
  async function sweep(ms: number) {
    const dir = dirname(path)
    await checkParent()
    const ps = await stat(dir, { bigint: true }).catch(() => undefined)
    const tail = dir.startsWith('/proc/self/fd/') ? '' : `:${dir}`
    const got = ps && sweepSlot(ps.ino ? `${ps.dev}:${ps.ino}:${ps.birthtimeNs}${tail}` : dir)
    if (!got) {
      return
    }
    let [{ slot, evicted }, stream, removed, eof] = [got, got.slot.cursor, 0, false]
    slot.cursor = undefined
    const onFail = async () => (await checkParent(), false as const)
    try {
      await evicted?.close().catch(() => {})
      stream ??= await openDirectory(dir).catch(() => undefined)
      for (let i = 0; stream && !eof && i < 16; i++) {
        const e = await stream.read().catch(onFail)
        const m = e ? TEMP_RE.exec(e.name) : ((eof = true), null)
        if (m) {
          const t = join(dir, m.input)
          const kill = (st: St) => withDead(t, st, ms, 1n, (f) => unlinkSame(f, t), m[1])
          removed += (await inspect(undefined, 1n, t).then(kill).catch(onFail)) ? 1 : 0
        }
      }
      slot.drain = removed > 0 || (slot.drain && !eof)
      slot.cursor = eof || !stream ? undefined : stream
    } finally {
      await (slot.cursor ? 0 : stream?.close().catch(() => {}))
      slot.busy = false
    }
  }
  return {
    async acquire(staleMs = 10_000) {
      await checkParent()
      const token = randomUUID()
      const tmp = `${path}.tmp-${token}`
      const file = await open(tmp, O_CREAT | O_EXCL | O_RDWR | O_NOFOLLOW, 0o600)
      let [info, linked]: [St | undefined, boolean] = [undefined, false]
      try {
        info = await file.stat({ bigint: true })
        await file.writeFile(JSON.stringify({ pid: process.pid, createdAt: Date.now(), token }))
        await inspect(info, 1n, tmp)
        await link(tmp, path)
        linked = true
        await remove(info, 2n, tmp)
        owned = await inspect(info)
        await sweep(staleMs)
        handle = file
      } catch (error) {
        const id = info ?? (await file.stat({ bigint: true }).catch(() => undefined))
        await file.close().catch(() => {})
        const clean = id ? (linked ? [tmp, path] : [tmp]) : []
        await Promise.allSettled(clean.map((p) => remove(id!, linked ? 2n : 1n, p)))
        throw error
      }
    },
    async stale(ms: number): Promise<boolean> {
      return withDead(path, await inspect(undefined, 2n), ms, 2n, async (file, token) => {
        const guard = privateDirectoryLock(`${path}.reclaim`, checkParent)
        const onErr = (e: unknown) =>
          codeOf(e) === 'EEXIST' ? guard.stale(ms).then(() => false) : Promise.reject(e)
        if (!(await guard.acquire(ms).then(() => true, onErr))) {
          return false
        }
        try {
          const cur = await inspect(undefined, 2n)
          if (!sameMtime(file, cur)) {
            return false
          }
          await unlink(path)
          const sib = cur.nlink === 2n && token ? `${path}.tmp-${token}` : ''
          return (await (sib ? remove(file, 1n, sib).catch(() => {}) : 0), true)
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
