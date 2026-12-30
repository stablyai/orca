import { randomBytes } from 'node:crypto'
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
const [MAX_MRK, RETRY_MS, BASE32] = [4096, [100, 300, 1000], 'abcdefghijklmnopqrstuvwxyz234567']
type Err = { error: unknown }
type Op = 'latch' | 'unlatch'
type OpE = { p: Promise<void>; op: Op; f: string }
type Src<T> = { fp: string | null; v: T }
type Leg = Src<Set<string>>
type Tmr = ReturnType<typeof setTimeout> | null
type Ent = readonly [string, string, bigint, string]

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
  const [ops, fail] = [new Map<string, OpE>(), new Map<string, Op>()]
  const [retryQ, keepT] = [new Map<string, number>(), new Map<string, string>()]
  const stopT = () => void (timer && (clearTimeout(timer), (timer = null)))
  const dropR = (k: string) => void (retryQ.delete(k) && !retryQ.size && stopT())
  const clearF = (k: string) => void (fail.delete(k), dropR(k))
  const sync = <T>(s: Src<T>, p: string, d: boolean, emp: () => T, rd: (p: string) => T | Err) => {
    const n = statFp(p, d)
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
      void (cM && ([cnt, writes] = [mrk.v[0].size, 0]))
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
      void (retryQ.delete(j), op && !ops.has(j) && enqueue(j, op, n - 1))
    const fn = () => void ((timer = null), !disposed && retryQ.forEach((n, j) => go(n, j)))
    const arm = () => void (!timer && (timer = setTimeout(fn, RETRY_MS[3 - left])).unref?.())
    void (!disposed && left > 0 && (retryQ.set(k, left), arm()))
  }
  const trim = () => {
    if (!dir || trimP) {
      return void (trimP && (trimAgain = true))
    }
    const step = async (): Promise<void> => {
      const [s, g] = [new Map(keepT), (k: string) => keepT.get(k) || s.get(k) || '']
      const f = (k: string, o = ops.get(k)) => (o?.op === 'unlatch' ? '' : o?.f || g(k))
      const b = (k: string) => !!f(k) || fail.get(k) === 'latch'
      const [del, n] = await ((trimAgain = (keepT.clear(), false)), trimExcess(dir, b, f))
      const rm = (k: string) => !b(k) && (!leg.v.has(k) || mrk.v[1].has(k)) && latched?.delete(k)
      del.forEach((k) => void (mrk.v[0].delete(k), rm(k)))
      return (([cnt, writes, mrk.v[2]] = [n, 0, false]), trimAgain ? step() : undefined)
    }
    const done = (e?: unknown) => void (e && warn('trim', e), (trimP = null))
    trimP = step().then(() => done(), done)
  }
  const enqueue = (k: string, op: Op, left = RETRY_MS.length): void => {
    let [nm, p] = [op === 'latch' ? `${b32Enc(k)}.${gen()}.v2` : '', Promise.resolve()]
    const ok = (r: string | boolean) => {
      const [cur, add, v2, t] = [ops.get(k)?.p === p, op === 'latch', ...mrk.v]
      const [had, f] = [add ? v2.has(k) : v2.delete(k), typeof r === 'string' ? r : '']
      void (cur && (clearF(k), f && keepCap(keepT, k, f)))
      void (add ? (v2.add(k), t.delete(k)) : (keepT.delete(k), r && t.add(k)))
      void (cnt !== null && (cnt = Math.max(0, cnt + (add ? +!had : -+had))))
      void (f && (trimP || (cnt ?? 512) >= MAX_LATCHED_HOSTS || ++writes >= 32) && trim())
    }
    const err = (e: unknown) =>
      void (warn('save', e), ops.get(k)?.p === p && (fail.set(k, op), retry(k, left)))
    p = (dropR(k), ops.get(k)?.p ?? Promise.resolve())
      .then(() => (filePath && dir ? persistKey(dir, filePath, k, nm, leg, uLeg) : false))
      .then(ok, err)
      .finally(() => void (ops.get(k)?.p === p && ops.delete(k)))
    ops.set(k, { p, op, f: nm })
  }
  const mutate = (raw: string, op: Op) => {
    const [k, add, mem] = [norm(raw), op === 'latch', filePath ? latched : (latched ??= new Set())]
    const chg = k ? (mem ? (add ? !mem.has(k) : mem.delete(k) || Boolean(filePath)) : true) : false
    const cur = k ? (void (add && mem?.add(k)), ops.get(k)?.op) : undefined
    const go = filePath && dir && k && cur !== op && (chg || fail.get(k) === op || cur)
    void (go && (fail.get(k) !== op && clearF(k), enqueue(k, op)))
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
      for (void (stop && ((disposed = true), stopT(), retryQ.clear())); ops.size || trimP;) {
        await Promise.allSettled([...Array.from(ops.values(), (e) => e.p), trimP])
      }
      void (stop && keepT.clear())
    }
  }
}
async function persistKey(dir: string, file: string, k: string, nm: string, leg: Leg, uLeg: Leg) {
  const [fsp, enc, add] = [fs.promises, nm ? nm.slice(0, nm.indexOf('.')) : b32Enc(k), Boolean(nm)]
  const rm = (n: string) => n.startsWith(`${enc}.`) && v2Split(n)?.[0] === k
  const ms = add ? [`${enc}.off`] : ((await fsp.readdir(dir).catch(noEnt)) ?? []).filter(rm)
  const p = (await ul(dir, ms), join(dir, nm || `${enc}.off`))
  const inLeg = add ? false : leg.v.has(k) || (await readLegacyAsync(file, k, leg, uLeg))
  const open = () => fsp.open(p, 'wx', 0o600).then((h) => h.close(), add ? undefined : noEx)
  const mk = () => fsp.mkdir(dir, { recursive: true, mode: 0o700 }).then(open)
  return (void ((add || inLeg) && (await mk())), add ? nm : inLeg)
}
async function readLegacyAsync(file: string, k: string, leg: Leg, uLeg: Leg): Promise<boolean> {
  const s = await fs.promises.stat(file, { bigint: true }).catch(noEnt)
  const fp = s ? fpOf(s, false, file) : 'missing'
  if (!isErr(fp) && (fp === 'missing' || fp === leg.fp || fp === uLeg.fp)) {
    return fp !== 'missing' && (fp === leg.fp ? leg.v : uLeg.v).has(k)
  }
  const got = isErr(fp) ? fp : await fr.readNodeFileWithinLimit(file, MAX_FILE_BYTES).catch(noEnt)
  const r = isErr(got) ? got : got ? parseLegacy(got.buffer) : new Set<string>()
  return isErr(r)
    ? Promise.reject(r.error)
    : (void (got && !isErr(fp) && ([uLeg.fp, uLeg.v] = [fp, r])), r.has(k))
}
async function trimExcess(dir: string, blk: (k: string) => boolean, keep: (k: string) => string) {
  const [fsp, m, s] = [fs.promises, rec<[string, string, string]>(), rec<Ent>()]
  let [keys, stK] = [0, 0]
  const addM = (n: string, p = v2Split(n)) => void (p && (keys += put(m, p[0], [n, p[0], p[1]])))
  ;((await fsp.readdir(dir).catch(noEnt)) ?? []).forEach((n) => addM(n))
  const [over, rm, b] = [keys > MAX_LATCHED_HOSTS, Array<string>(), Array<Ent>()]
  const nd = Object.values(m).flatMap((xs) => (over || xs.length > 1 ? (++stK, xs) : []))
  const st = ([n, k, g]: [string, string, string]) =>
    fsp.stat(join(dir, n), { bigint: true }).then((x): Ent => [n, k, x.mtimeNs, g], noEnt)
  let a = keys - stK
  for (let i = 0; i < nd.length; i += 32) {
    ;(await Promise.all(nd.slice(i, i + 32).map(st))).forEach((x) => (a += x ? put(s, x[1], x) : 0))
  }
  const c = (x: Ent, y: Ent) => dCmp(x[2], y[2]) || dCmp(x[3], y[3]) || dCmp(x[0], y[0])
  const d = (x: Ent, y: Ent) => +(x[0] === keep(x[1])) - +(y[0] === keep(y[1])) || c(x, y)
  Object.values(s).forEach((x) => void (b.push(x.sort(d).pop()!), x.forEach((e) => rm.push(e[0]))))
  const [cap, open] = [Math.max(0, a - MAX_LATCHED_HOSTS), (e: Ent) => !blk(e[1])]
  const ev = over ? b.filter(open).sort(c).slice(0, cap) : []
  await ul(dir, [...rm, ...ev.map((e) => e[0])])
  return [ev.map((e) => e[1]), a - ev.length] as const
}
const fpOf = (s: fs.BigIntStats, isDir: boolean, p: string): string | Err =>
  s.isDirectory() !== isDir
    ? { error: new Error(`Unexpected file type at ${p}`) }
    : `${s.dev}:${s.ino}:${s.size}:${s.mode & 0o7777n}:${s.ctimeNs}:${s.mtimeNs}:${s.birthtimeNs}`
const statFp = (p: string, d: boolean) =>
  tryE(() => fpOf(fs.statSync(p, { bigint: true }), d, p), 'missing')
const readMarkers = (dir: string) =>
  tryE(() => {
    const r = empM()
    for (const n of fs.readdirSync(dir).slice(0, MAX_MRK)) {
      const [p, o] = [v2Split(n), n.endsWith('.off') ? b32Dec(n.slice(0, -4)) : null]
      void (p ? (r[0].has(p[0]) && (r[2] = true), r[0].add(p[0])) : o && r[1].add(o))
    }
    return r
  }, empM())
function v2Split(n: string): [string, string] | null {
  const b = n.endsWith('.v2') ? n.slice(0, -3) : ''
  const [i, g] = [b.indexOf('.'), b.slice(b.indexOf('.') + 1)]
  const k = b && (i < 0 || /^[0-9a-z-]+$/.test(g)) ? b32Dec(i < 0 ? b : b.slice(0, i)) : null
  return k ? [k, i < 0 ? '' : g] : null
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
const empM = (): [Set<string>, Set<string>, boolean] => [new Set(), new Set(), false]
const rec = <T>(): Record<string, T[]> => Object.create(null)
const put = <T>(m: Record<string, T[]>, k: string, v: T) => +((m[k] ??= []).push(v) === 1)
const dCmp = <T extends bigint | string>(a: T, b: T) => +(a > b) - +(a < b)
async function ul(d: string, ns: string[]) {
  for (let i = 0; i < ns.length; i += 32) {
    await Promise.all(ns.slice(i, i + 32).map((n) => fs.promises.unlink(join(d, n)).catch(noEnt)))
  }
}
const gen = () => `${Date.now().toString(36).padStart(9, '0')}-${randomBytes(4).toString('hex')}`
const keepCap = (s: Map<string, string>, k: string, f: string, max = MAX_LATCHED_HOSTS) =>
  void (s.delete(k), s.size >= max && s.delete(s.keys().next().value ?? k), s.set(k, f))
const ign = (c: string) => (e: unknown) => (code(e) === c ? undefined : Promise.reject(e))
const [noEnt, noEx] = [ign('ENOENT'), ign('EEXIST')]
const warn = (o: string, e: unknown) => console.warn(`[remote-runtime] Could not ${o} E2EE v2:`, e)
const norm = (k: unknown): string | null =>
  typeof k === 'string' && k.length > 0 && Buffer.byteLength(k) <= MAX_HOST_KEY_LENGTH ? k : null
const isErr = (v: unknown): v is Err => typeof v === 'object' && v !== null && 'error' in v
const code = (e: unknown) => (typeof e === 'object' && e !== null && 'code' in e ? e.code : null)
