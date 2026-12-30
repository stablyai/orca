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
const [RM, BASE32] = [[100, 300, 1000], 'abcdefghijklmnopqrstuvwxyz234567']
type Err = { error: unknown }
type Op = 'latch' | 'unlatch'
type OpE = { p: Promise<void>; op: Op }
type Src<T> = { fp: string | null; v: T }
type B = [string, string, string]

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
  let [end, again, writes, lastSeq, cnt] = [false, false, 0, 0, -1]
  let [tm, tp]: [ReturnType<typeof setTimeout> | null, Promise<void> | null] = [null, null]
  const [ops, fail, rq] = [new Map<string, OpE>(), new Map<string, Op>(), new Map<string, number>()]
  const [leg, l2, fsp, df] = [empL(), empL(), fs.promises, new Set<string>()]
  const mrk: Src<ReturnType<typeof empM>> = { fp: null, v: empM() }
  const stopT = () => void (tm && (clearTimeout(tm), (tm = null)))
  const clr = (k: string, f = 1) => void (f && fail.delete(k), rq.delete(k) && !rq.size && stopT())
  const sync = <T>(s: Src<T>, p: string, d: boolean, emp: () => T, rd: (p: string) => T | Err) => {
    const n = tryE(() => fpOf(fs.statSync(p, BI), d, p), 'missing')
    const v = isErr(n) || n === s.fp ? null : n === 'missing' ? emp() : tryE(() => rd(p), emp())
    const [op, e] = isErr(n) ? ['inspect', n.error] : isErr(v) ? ['read', v.error] : ['', null]
    const ok = !op && v !== null && !isErr(n) && !isErr(v)
    return op ? ((s.fp = null), warn(op, e), false) : ok ? ((s.fp = n), (s.v = v), true) : false
  }
  const load = (): Set<string> => {
    const current = latched ?? new Set<string>()
    if (filePath && dir) {
      const r = (p: string) => parseLegacy(fr.readNodeFileSyncWithinLimit(p, MAX_FILE_BYTES).buffer)
      const cL = sync(leg, filePath, false, () => new Set(), r)
      const cM = sync(mrk, dir, true, empM, rdM) && (([cnt, writes] = [mrk.v[0].size, 0]), 1)
      if (!latched || cL || cM) {
        const [c, [v2, off, , nm]] = [(current.clear(), current), mrk.v]
        void (v2.forEach((k) => c.add(k)), leg.v.forEach((k) => !off.has(k) && c.add(k)))
        fail.forEach((o, k) => void (o === 'latch' ? c.add(k) : (c.delete(k), nm.delete(k))))
        ops.forEach((e, k) => void (e.op === 'latch' ? c.add(k) : (c.delete(k), nm.delete(k))))
      }
    }
    latched = current
    return current
  }
  const retry = (k: string, l: number) => {
    const go = (n: number, j: string, op = fail.get(j)) =>
      void (rq.delete(j), op && !ops.has(j) && enqueue(j, op, n - 1))
    const fn = () => void ((tm = null), !end && rq.forEach((n, j) => go(n, j)))
    void (!end && l > 0 && (rq.set(k, l), !tm && (tm = setTimeout(fn, RM[3 - l])).unref?.()))
  }
  const prot = (k: string) => ops.get(k)?.op === 'latch' || fail.get(k) === 'latch'
  const step = async (d: string): Promise<void> => {
    const [bk, old, rm, dec] = [dict<B>(), dict<string>(), Array<string>(), mkDec()]
    void ((again = false), mrk.v[3].forEach((f, k) => (old[k] = f)))
    for (const n of await ls(d)) {
      const [k, g] = v2Split(n, dec) ?? ['', '']
      const [c, w] = [k ? bk[k] : null, k && bk[k] ? hi(n, g, bk[k][1], bk[k][2]) : false]
      void (k && (c && rm.push(w ? c[1] : n), (!c || w) && (bk[k] = [k, n, g])))
    }
    const g = (k: string) => !(k in bk) && ops.get(k)?.op !== 'latch'
    mrk.v[3].forEach((f, k) => void (g(k) && f === old[k] && mrk.v[3].delete(k)))
    mrk.v[0].forEach((k) => void (g(k) && !mrk.v[3].has(k) && mrk.v[0].delete(k)))
    const [cmp, vs] = [(a: B, b: B) => dc(a[2], b[2]) || dc(a[1], b[1]), Object.values(bk)]
    const ex = (df.clear(), vs.length > 512 ? vs.sort(cmp).slice(0, vs.length - 512) : [])
    const ev = ex.filter(([k, n]) => (prot(k) ? (df.add(k), false) : (rm.push(n), delete bk[k])))
    const [v2, off, , nm] = (await ul(d, rm), mrk.v)
    ev.forEach(([k, n]) => {
      const ok = !prot(k) && (!nm.has(k) || nm.get(k) === n || nm.get(k) === old[k])
      void (ok && (nm.delete(k), v2.delete(k), (!leg.v.has(k) || off.has(k)) && latched?.delete(k)))
    })
    const up = ([k, n, g]: B, c = nm.get(k)) =>
      void (c && c !== n && hi(n, g, c, v2Split(c, dec)![1]) && put(nm, k, n))
    Object.values(bk).forEach((e) => up(e))
    return (([cnt, writes, mrk.v[2]] = [vs.length - ev.length, 0, false]), again ? step(d) : void 0)
  }
  const dt = (e?: unknown) => void (e && warn('trim', e), (tp = null))
  const trim = () => void (dir && (tp ? (again = true) : (tp = step(dir).then(() => dt(), dt))))
  const readLeg = async (f: string, k: string): Promise<boolean> => {
    const fp = await okFp((await fsp.stat(f, BI).then((s) => fpOf(s, false, f), noEnt)) ?? '')
    const hit = !fp ? new Set<string>() : fp === leg.fp ? leg.v : fp === l2.fp ? l2.v : null
    const got = hit ? null : await fr.readNodeFileWithinLimit(f, MAX_FILE_BYTES).catch(noEnt)
    const r = hit ?? (await okFp(got ? parseLegacy(got.buffer) : new Set<string>()))
    return (void (got && ([l2.fp, l2.v] = [fp, r])), r.has(k))
  }
  const save = async (k: string, op: Op, chk: boolean, d = dir!, f = filePath!) => {
    const [enc, o] = [b32Enc(k), { recursive: true, mode: 0o700 }]
    const mk = (p: string, c?: (x: unknown) => unknown) =>
      fsp.mkdir(d, o).then(() => fsp.open(p, 'wx', 0o600).then((h) => h.close(), c))
    if (op === 'unlatch') {
      const ms = (await ls(d)).filter((n) => n.startsWith(`${enc}.`) && v2Split(n)?.[0] === k)
      const inL = (await ul(d, ms), leg.v.has(k) || (await readLeg(f, k)))
      return (void (inL && (await mk(join(d, `${enc}.off`), (e) => noEnt(e, 'EEXIST')))), inL)
    }
    const [cur, ex] = [mrk.v[3].get(k), (n: string) => fsp.access(join(d, n)).then(() => 1, noEnt)]
    const hit = chk && (cur ? await ex(cur) : leg.v.has(k) && !(await ex(`${enc}.off`)))
    const hx = () => (lastSeq = Math.max(Date.now(), ++lastSeq)).toString(16).padStart(14, '0')
    const nm = hit ? '' : `${enc}.${hx()}-${crypto.randomBytes(4).toString('hex')}.v2`
    return nm && (await ul(d, [`${enc}.off`]), await mk(join(d, nm)), nm)
  }
  const enqueue = (k: string, op: Op, l = RM.length, chk = false): void => {
    let [e, tr]: [OpE, boolean] = [{ p: Promise.resolve(), op }, false]
    const is = () => ops.get(k) === e
    const ok = (r: string | boolean) => {
      const [cur, add, v2, t, , nm] = [is(), op === 'latch', ...mrk.v]
      const [had, f] = [add ? v2.has(k) : v2.delete(k), typeof r === 'string' ? r : '']
      void (cur && clr(k), add ? f && (v2.add(k), t.delete(k)) : r && t.add(k))
      void (cnt >= 0 && (!add || f) && (cnt = Math.max(0, cnt + (add ? +!had : -+had))))
      tr = !!(add && f && (cur && put(nm, k, f), tp || cnt < 0 || cnt > 511 || ++writes > 31))
    }
    const err = (x: unknown) => void (warn('save', x), is() && (fail.set(k, op), retry(k, l)))
    const p = (clr(k, 0), ops.get(k)?.p ?? Promise.resolve()).then(() => save(k, op, chk))
    const f = () => void (is() && ops.delete(k), (tr || (!prot(k) && df.delete(k))) && trim())
    ops.set(k, ((e.p = p.then(ok, err).finally(f)), e))
  }
  const mutate = (raw: string, op: Op) => {
    const [k, add, mem] = [norm(raw), op === 'latch', filePath ? latched : (latched ??= new Set())]
    const [cur, hasM] = k ? [ops.get(k)?.op, (mem ?? mrk.v[0]).has(k)] : [undefined, false]
    const chg = !k ? false : !mem ? true : add ? (mem.add(k), !hasM) : mem.delete(k) || !!filePath
    const warm = Boolean(k && (!add ? (mrk.v[3].delete(k), 0) : hasM && !cur && !fail.has(k)))
    const go = filePath && dir && cur !== op && (chg || warm || (k && fail.get(k) === op) || cur)
    void (k && go && (fail.get(k) !== op && clr(k), enqueue(k, op, RM.length, warm)))
  }
  return {
    // Why re-read: the other process (desktop or CLI) may have latched the host since.
    hydrate: async () => {
      load()
      void (!end && (mrk.v[2] || mrk.v[0].size > MAX_LATCHED_HOSTS) && trim())
    },
    // Why never null: the file read is synchronous, so the answer is always known.
    isLatched: (hostPublicKeyB64) => (latched ?? load()).has(hostPublicKeyB64),
    latch: (k) => mutate(k, 'latch'),
    unlatch: (k) => mutate(k, 'unlatch'),
    flush: async (stop = false) => {
      for (void (stop && ((end = true), stopT(), rq.clear())); ops.size || tp;) {
        await Promise.allSettled([...Array.from(ops.values(), (e) => e.p), tp])
      }
    }
  }
}
const fpOf = (s: fs.BigIntStats, d: boolean, p: string): string | Err =>
  s.isDirectory() !== d
    ? { error: new Error(`Unexpected file type at ${p}`) }
    : `${s.dev}:${s.ino}:${s.size}:${s.mode & 0o7777n}:${s.ctimeNs}:${s.mtimeNs}:${s.birthtimeNs}`
const empL = (): Src<Set<string>> => ({ fp: null, v: new Set() })
const dict = <T>(): Record<string, T> => Object.create(null)
function mkDec(c = dict<string | null>()) {
  return (s: string) => (s in c ? c[s] : (c[s] = b32Dec(s)))
}
function rdM(dir: string) {
  const [m, dec, bg] = [empM(), mkDec(), dict<[string, string]>()]
  for (const n of fs.readdirSync(dir)) {
    const [p, o] = [v2Split(n, dec), n.endsWith('.off') ? dec(n.slice(0, -4)) : null]
    const [k, g, pv] = p ? [p[0], p[1], bg[p[0]]] : ['', '', undefined]
    void (k ? (m[0].add(k), pv && (m[2] = true)) : o && m[1].add(o))
    void (k && (!pv || hi(n, g, pv[0], pv[1])) && ((bg[k] = [n, g]), put(m[3], k, n)))
  }
  return m
}
function v2Split(n: string, dec = b32Dec): [string, string] | null {
  const b = n.endsWith('.v2') ? n.slice(0, -3) : ''
  const [i, r] = [b.indexOf('.'), b.includes('.') ? b.slice(b.indexOf('.') + 1) : '']
  const k = b && (i === -1 || /^[0-9a-z-]+$/.test(r)) ? dec(i === -1 ? b : b.slice(0, i)) : null
  return k ? [k, `${+/^[0-9a-f]{14}-[0-9a-f]{8}$/.test(r)}:${r}`] : null
}
const parseLegacy = (raw: string | Buffer) =>
  tryE<Set<string>>(() => {
    const p: unknown = JSON.parse(String(raw))
    const h = typeof p === 'object' && p && 'hosts' in p && Array.isArray(p.hosts) ? p.hosts : null
    return h ? new Set(h.flatMap((k) => norm(k) ?? []).slice(-512)) : { error: new Error('Bad') }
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
type Mrk = [Set<string>, Set<string>, boolean, Map<string, string>]
const empM = (): Mrk => [new Set(), new Set(), false, new Map()]
const put = (m: Map<string, string>, k: string, f: string) =>
  void (m.delete(k), m.set(k, f), m.size > 512 && m.delete(m.keys().next().value!))
const [BI, dc] = [{ bigint: true }, (a: string, b: string) => +(a > b) - +(a < b)] as const
const hi = (n: string, g: string, o: string, og: string) => (dc(g, og) || dc(n, o)) > 0
const ls = async (d: string) => (await fs.promises.readdir(d).catch(noEnt)) ?? []
async function ul(d: string, ns: string[]) {
  for (let i = 0; i < ns.length; i += 32) {
    await Promise.all(ns.slice(i, i + 32).map((n) => fs.promises.unlink(join(d, n)).catch(noEnt)))
  }
}
const okFp = <T>(v: T | Err) => (isErr(v) ? Promise.reject(v.error) : v)
const noEnt = (e: unknown, c = 'ENOENT') => (code(e) === c ? undefined : Promise.reject(e))
const warn = (o: string, e: unknown) => console.warn(`[remote-runtime] Could not ${o} E2EE v2:`, e)
const norm = (k: unknown) => (typeof k === 'string' && k && Buffer.byteLength(k) <= 128 ? k : null)
const isErr = (v: unknown): v is Err => typeof v === 'object' && v !== null && 'error' in v
const code = (e: unknown) => (typeof e === 'object' && e !== null && 'code' in e ? e.code : null)
