import crypto from 'node:crypto'
import fs from 'node:fs'
import { join } from 'node:path'
import * as fr from '../../../file-content/node-bounded-file-reader'
import type { PairedE2EEV2LatchStore } from '../paired-e2ee-framing-policy'

export type NodeE2EEV2HostLatchStore = PairedE2EEV2LatchStore & {
  /** Only after the host itself, over a channel keyed to its pinned key, shows it predates v2 token auth. */
  unlatch: (hostPublicKeyB64: string) => void
  flush: (stop?: boolean) => Promise<void>
}

export const REMOTE_RUNTIME_E2EE_V2_HOSTS_FILENAME = 'remote-runtime-e2ee-v2-hosts.json'
const MAX_LATCHED_HOSTS = 512
const MAX_FILE_BYTES = 64 * 1024
const MAX_HOST_KEY_LENGTH = 128
const [RETRY_MS, BASE32] = [[100, 300, 1000], 'abcdefghijklmnopqrstuvwxyz234567']
const [MAX_SEQ, V2_G] = [2 ** 53 - 1e6, /^[a-z2-7]+\.([0-9a-f]{14})-[0-9a-f]{8}\.v2$/]
type Err = { error: unknown }
type Op = 'latch' | 'unlatch'
type Src<T> = { fp: string | null; v: T }
type Leg = Src<Set<string>>
type Tmr = ReturnType<typeof setTimeout> | null
type SeqS = { max: number; fp: string; live: number; p: Promise<void> | null }

let configured: { userDataPath: string | null; store: NodeE2EEV2HostLatchStore } | null = null

/** Persist v2-capable hosts in this profile; the desktop app and the CLI share it. */
export function configureRemoteRuntimeE2EEV2HostLatch(userDataPath: string | null) {
  if (configured?.userDataPath === userDataPath) {
    return configured.store
  }
  void configured?.store.flush(true)
  configured = {
    userDataPath,
    store: createNodeE2EEV2HostLatchStore(
      userDataPath ? join(userDataPath, REMOTE_RUNTIME_E2EE_V2_HOSTS_FILENAME) : null
    )
  }
  return configured.store
}

/** Unconfigured processes (tests, tools) keep the latch in memory. */
export function remoteRuntimeE2EEV2HostLatchStore(): NodeE2EEV2HostLatchStore {
  configured ??= { userDataPath: null, store: createNodeE2EEV2HostLatchStore(null) }
  return configured.store
}

/**
 * Hosts (by pinned public key) this profile has authenticated with E2EE v2. Shared by the desktop
 * app and the CLI through the profile directory; a null path keeps the latch in memory only.
 */
export function createNodeE2EEV2HostLatchStore(filePath: string | null): NodeE2EEV2HostLatchStore {
  const dir = filePath?.endsWith('.json') ? filePath.slice(0, -5) : filePath && `${filePath}-d`
  let latched: Set<string> | null = null
  let [disposed, trimAgain, writes] = [false, false, 0]
  let [cnt, timer, trimP]: [number | null, Tmr, Promise<void> | null] = [null, null, null]
  const [leg, uLeg] = Array.from({ length: 2 }, (): Leg => ({ fp: null, v: new Set() }))
  const mrk: Src<ReturnType<typeof empM>> = { fp: null, v: empM() }
  const [ops, fail] = [new Map<string, { p: Promise<void>; op: Op }>(), new Map<string, Op>()]
  const [rq, q]: [Map<string, number>, SeqS] = [new Map(), { max: 0, fp: '', live: 0, p: null }]
  const stopT = () => void (timer && (clearTimeout(timer), (timer = null)))
  const clr = (k: string, f = 1) => void (f && fail.delete(k), rq.delete(k) && !rq.size && stopT())
  const sync = <T>(s: Src<T>, p: string, d: boolean, emp: () => T, rd: (p: string) => T | Err) => {
    const n = tryE(() => fpOf(fs.statSync(p, BI), d, p), 'missing')
    const v = isErr(n) || n === s.fp ? null : n === 'missing' ? emp() : rd(p)
    const [op, e] = isErr(n) ? ['inspect', n.error] : isErr(v) ? ['read', v.error] : ['', null]
    const ok = !op && v !== null && !isErr(n) && !isErr(v)
    return op ? ((s.fp = null), warn(op, e), false) : ok ? ((s.fp = n), (s.v = v), true) : false
  }
  const load = (): Set<string> => {
    const current = latched ?? new Set<string>()
    if (filePath && dir) {
      const r = (p: string) => parseLegacy(fr.readNodeFileSyncWithinLimit(p, MAX_FILE_BYTES).buffer)
      const rd = (p: string) => tryE(() => r(p), new Set<string>())
      const cL = sync(leg, filePath, false, () => new Set(), rd)
      const cM = sync(mrk, dir, true, empM, readMarkers)
      void (cM && (([cnt, writes] = [mrk.v[0].size, 0]), (q.max = Math.max(q.max, mrk.v[3]))))
      void (cM && !q.live && (q.fp = mrk.fp ?? ''))
      if (!latched || cL || cM) {
        void (current.clear(), mrk.v[0].forEach((k) => current.add(k)))
        leg.v.forEach((k) => void (!mrk.v[1].has(k) && current.add(k)))
        fail.forEach((op, k) => void (op === 'latch' ? current.add(k) : current.delete(k)))
        ops.forEach((e, k) => void (e.op === 'latch' ? current.add(k) : current.delete(k)))
      }
    }
    latched = current
    return current
  }
  const retry = (k: string, left: number) => {
    const go = (n: number, j: string, op = fail.get(j)) =>
      void (rq.delete(j), op && !ops.has(j) && enqueue(j, op, n - 1))
    const fn = () => void ((timer = null), !disposed && rq.forEach((n, j) => go(n, j)))
    const arm = () => void (!timer && (timer = setTimeout(fn, RETRY_MS[3 - left])).unref?.())
    void (!disposed && left > 0 && (rq.set(k, left), arm()))
  }
  const trim = () => {
    const step = async (d: string): Promise<void> => {
      const b = (k: string) => ops.get(k)?.op === 'latch' || fail.get(k) === 'latch'
      const [del, n, ms] = await ((trimAgain = false), trimExcess(d, b))
      const rm = (k: string) => !b(k) && (!leg.v.has(k) || mrk.v[1].has(k)) && latched?.delete(k)
      void (del.forEach((k) => void (mrk.v[0].delete(k), rm(k))), ms > q.max && (q.max = ms))
      return (([cnt, writes, mrk.v[2]] = [n, 0, false]), trimAgain ? step(d) : undefined)
    }
    const done = (e?: unknown) => void (e && warn('trim', e), (trimP = null))
    void (dir && (trimP ? (trimAgain = true) : (trimP = step(dir).then(() => done(), done))))
  }
  const enqueue = (k: string, op: Op, left = RETRY_MS.length): void => {
    let p = Promise.resolve()
    const ok = (r: boolean) => {
      const [cur, add, v2, t] = [ops.get(k)?.p === p, op === 'latch', ...mrk.v]
      const had = add ? v2.has(k) : v2.delete(k)
      void (cur && clr(k), add ? (v2.add(k), t.delete(k)) : r && t.add(k))
      void (cnt !== null && (cnt = Math.max(0, cnt + (add ? +!had : -+had))))
      void (add && r && (trimP || (cnt ?? 512) >= MAX_LATCHED_HOSTS || ++writes >= 32) && trim())
    }
    const err = (e: unknown) =>
      void (warn('save', e), ops.get(k)?.p === p && (fail.set(k, op), retry(k, left)))
    const run = () => (filePath && dir ? persistKey(dir, filePath, k, op, leg, uLeg, q) : false)
    p = (clr(k, 0), ops.get(k)?.p ?? Promise.resolve()).then(run).then(ok, err)
    p = p.finally(() => void (ops.get(k)?.p === p && ops.delete(k)))
    ops.set(k, { p, op })
  }
  const mutate = (raw: string, op: Op) => {
    const [k, add, mem] = [norm(raw), op === 'latch', filePath ? latched : (latched ??= new Set())]
    const chg = k ? (mem ? (add ? !mem.has(k) : mem.delete(k) || Boolean(filePath)) : true) : false
    const cur = k ? (void (add && mem?.add(k)), ops.get(k)?.op) : undefined
    const go = filePath && dir && k && cur !== op && (chg || fail.get(k) === op || cur)
    void (go && (fail.get(k) !== op && clr(k), enqueue(k, op)))
  }
  return {
    // Why re-read: the other process (desktop or CLI) may have latched the host since.
    hydrate: async () => {
      load()
      void (!disposed && (mrk.v[0].size > MAX_LATCHED_HOSTS || mrk.v[2]) && trim())
    },
    // Why never null: the file read is synchronous, so the answer is always known.
    isLatched: (hostPublicKeyB64) => (latched ?? load()).has(hostPublicKeyB64),
    latch: (k) => mutate(k, 'latch'),
    unlatch: (k) => mutate(k, 'unlatch'),
    flush: async (stop = false) => {
      for (void (stop && ((disposed = true), stopT(), rq.clear())); ops.size || trimP;) {
        await Promise.allSettled([...Array.from(ops.values(), (e) => e.p), trimP])
      }
    }
  }
}
async function persistKey(d: string, f: string, k: string, op: Op, l: Leg, u: Leg, q: SeqS) {
  const [fsp, enc, o] = [fs.promises, b32Enc(k), { recursive: true, mode: 0o700 }]
  const mk = (p: string, c?: (e: unknown) => unknown) =>
    fsp.mkdir(d, o).then(() => fsp.open(p, 'wx', 0o600).then((h) => h.close(), c))
  if (op === 'unlatch') {
    const ms = (await ls(d)).filter((n) => n.startsWith(`${enc}.`) && v2Split(n)?.[0] === k)
    const inL = (await ul(d, ms), l.v.has(k) || (await readLegacyAsync(f, k, l, u)))
    return (void (inL && (await mk(join(d, `${enc}.off`), noEx))), inL)
  }
  const sync = async () => {
    const fp = await okFp((await statFpA(d, true)) ?? 'missing')
    const ns = fp !== 'missing' && fp !== q.fp ? await ls(d) : null
    void (ns && (ns.forEach((n) => (q.max = Math.max(q.max, pSeq(n, MAX_SEQ)))), (q.fp = fp)))
  }
  let ok = (await ul(d, [`${enc}.off`]), false)
  void (q.live++ === 0 && (q.p = sync().finally(() => void (q.p = null))))
  try {
    const s = (await q.p, Math.min(2 ** 53 - 1, Math.max(Date.now(), q.max + 1)))
    const g = `${s.toString(16).padStart(14, '0')}-${crypto.randomBytes(4).toString('hex')}`
    return ((q.max = s), await mk(join(d, `${enc}.${g}.v2`)), (ok = true))
  } finally {
    const nf = ok && q.live === 1 ? await statFpA(d, true).catch(() => '') : ok ? q.fp : ''
    ;[q.fp, q.live] = [nf && !isErr(nf) ? nf : '', q.live - 1]
  }
}
async function readLegacyAsync(f: string, k: string, l: Leg, u: Leg): Promise<boolean> {
  const fp = await okFp((await statFpA(f, false)) ?? 'missing')
  const hit = fp === 'missing' ? new Set<string>() : fp === l.fp ? l.v : fp === u.fp ? u.v : null
  const got = hit ? null : await fr.readNodeFileWithinLimit(f, MAX_FILE_BYTES).catch(noEnt)
  const r = hit ?? (await okFp(got ? parseLegacy(got.buffer) : new Set<string>()))
  return (void (got && ([u.fp, u.v] = [fp, r])), r.has(k))
}
async function trimExcess(dir: string, blk: (k: string) => boolean) {
  const [best, rm]: [Record<string, [string, string, string]>, string[]] = [Object.create(null), []]
  let [keys, maxS] = [0, 0]
  for (const n of await ls(dir)) {
    const p = v2Split(n)
    const [[k, g, s], c] = p ? [p, best[p[0]]] : [['', '', 0], undefined]
    const win = Boolean(p && (!c || dCmp(g, c[2]) > 0 || (g === c[2] && n > c[0])))
    void (p && ((maxS = Math.max(maxS, s)), !c && ++keys, c && rm.push(win ? c[0] : n)))
    void (win && (best[k] = [n, k, g]))
  }
  const [cap, open] = [keys - MAX_LATCHED_HOSTS, (e: string[]) => !blk(e[1])]
  const cmp = (a: string[], b: string[]) => dCmp(a[2], b[2]) || dCmp(a[0], b[0])
  const ev = cap > 0 ? Object.values(best).filter(open).sort(cmp).slice(0, cap) : []
  await ul(dir, [...rm, ...ev.map((e) => e[0])])
  return [ev.map((e) => e[1]), keys - ev.length, maxS] as const
}
const fpOf = (s: fs.BigIntStats, isDir: boolean, p: string): string | Err =>
  s.isDirectory() !== isDir
    ? { error: new Error(`Unexpected file type at ${p}`) }
    : `${s.dev}:${s.ino}:${s.size}:${s.mode & 0o7777n}:${s.ctimeNs}:${s.mtimeNs}:${s.birthtimeNs}`
const statFpA = (p: string, d: boolean) => fs.promises.stat(p, BI).then((s) => fpOf(s, d, p), noEnt)
const readMarkers = (dir: string) =>
  tryE<ReturnType<typeof empM>>(() => {
    const [v, t, m] = [new Set<string>(), new Set<string>(), [0, 0]]
    for (const n of fs.readdirSync(dir).slice(0, 4096)) {
      const [p, o] = [v2Split(n), n.endsWith('.off') ? b32Dec(n.slice(0, -4)) : null]
      void (p ? ((m[0] |= +v.has(p[0])), v.add(p[0]), p[2] > m[1] && (m[1] = p[2])) : o && t.add(o))
    }
    return [v, t, Boolean(m[0]), m[1]]
  }, empM())
const pSeq = (n: string, x: number, m = V2_G.exec(n), s = m ? +`0x${m[1]}` : 0) => (s <= x ? s : 0)
function v2Split(n: string): [string, string, number] | null {
  const b = n.endsWith('.v2') ? n.slice(0, -3) : ''
  const [i, g] = [b.indexOf('.'), b.slice(b.indexOf('.') + 1)]
  const k = b && (i < 0 || /^[0-9a-z-]+$/.test(g)) ? b32Dec(i < 0 ? b : b.slice(0, i)) : null
  const s = k && i >= 0 ? pSeq(n, 2 ** 53 - 1) : 0
  return k ? [k, `${+Boolean(s)}:${i < 0 ? '' : g}`, s <= MAX_SEQ ? s : 0] : null
}
const parseLegacy = (raw: string | Buffer) =>
  tryE<Set<string>>(() => {
    const p: unknown = JSON.parse(String(raw))
    const h = typeof p === 'object' && p !== null && 'hosts' in p ? p.hosts : null
    const ok = Array.isArray(h) ? h.map(norm).filter((k): k is string => k !== null) : null
    return ok ? new Set(ok.slice(-MAX_LATCHED_HOSTS)) : { error: new Error('Invalid latch file') }
  })
function b32Enc(key: string): string {
  let [out, bits, val] = ['', 0, 0]
  for (const b of Buffer.from(key)) {
    for (val = (val << 8) | b, bits += 8; bits >= 5; bits -= 5) {
      out += BASE32[(val >>> (bits - 5)) & 31]
    }
  }
  return bits ? out + BASE32[(val << (5 - bits)) & 31] : out
}
function b32Dec(enc: string): string | null {
  let [out, i, bits, val, d] = [Array<number>(), 0, 0, 0, 0]
  for (; i < enc.length && (d = BASE32.indexOf(enc[i])) >= 0; i++) {
    for (val = (val << 5) | d, bits += 5; bits >= 8; bits -= 8) {
      out.push((val >>> (bits - 8)) & 0xff)
    }
  }
  const dec = i < enc.length || out.length > MAX_HOST_KEY_LENGTH ? '' : Buffer.from(out).toString()
  return dec && b32Enc(dec) === enc ? dec : null
}
function tryE<T>(fn: () => T | Err, miss?: T): T | Err {
  try {
    return fn()
  } catch (e) {
    return miss !== undefined && code(e) === 'ENOENT' ? miss : { error: e }
  }
}
const empM = (): [Set<string>, Set<string>, boolean, number] => [new Set(), new Set(), false, 0]
const [BI, dCmp] = [{ bigint: true }, (a: string, b: string) => +(a > b) - +(a < b)] as const
const ls = async (d: string) => (await fs.promises.readdir(d).catch(noEnt)) ?? []
async function ul(d: string, ns: string[]) {
  for (let i = 0; i < ns.length; i += 32) {
    await Promise.all(ns.slice(i, i + 32).map((n) => fs.promises.unlink(join(d, n)).catch(noEnt)))
  }
}
const okFp = <T>(v: T | Err) => (isErr(v) ? Promise.reject(v.error) : v)
const ign = (c: string) => (e: unknown) => (code(e) === c ? undefined : Promise.reject(e))
const [noEnt, noEx] = [ign('ENOENT'), ign('EEXIST')]
const warn = (o: string, e: unknown) => console.warn(`[remote-runtime] Could not ${o} E2EE v2:`, e)
const norm = (k: unknown) => (typeof k === 'string' && k && Buffer.byteLength(k) <= 128 ? k : null)
const isErr = (v: unknown): v is Err => typeof v === 'object' && v !== null && 'error' in v
const code = (e: unknown) => (typeof e === 'object' && e !== null && 'code' in e ? e.code : null)
