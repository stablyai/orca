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
type Err = { error: unknown }
type Op = 'latch' | 'unlatch'
type OpE = { p: Promise<void>; op: Op }
type Src<T> = { fp: string | null; v: T }
type Tmr = ReturnType<typeof setTimeout> | null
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
  let [disposed, again, writes, lastSeq] = [false, false, 0, 0]
  let [cnt, timer, tp]: [number | null, Tmr, Promise<void> | null] = [null, null, null]
  const [ops, fail, rq] = [new Map<string, OpE>(), new Map<string, Op>(), new Map<string, number>()]
  const [leg, l2, fsp, df] = [empL(), empL(), fs.promises, new Set<string>()]
  const mrk: Src<ReturnType<typeof empM>> = { fp: null, v: empM() }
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
      void (cM && ([cnt, writes] = [mrk.v[0].size, 0]))
      if (!latched || cL || cM) {
        void (current.clear(), mrk.v[0].forEach((_, k) => current.add(k)))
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
  const prot = (k: string) => ops.get(k)?.op === 'latch' || fail.get(k) === 'latch'
  const step = async (d: string): Promise<void> => {
    const bk: Record<string, B> = Object.create(null)
    const [rm, dec] = ((again = false), [Array<string>(), mkDec()])
    for (const n of await ls(d)) {
      const [k, g] = v2Split(n, dec) ?? ['', '']
      const [c, w] = [k ? bk[k] : null, k && bk[k] ? hi(n, g, bk[k][1], bk[k][2]) : false]
      void (!k ? 0 : !c ? (bk[k] = [k, n, g]) : rm.push(w ? c[1] : n))
      void (c && w && ([c[1], c[2]] = [n, g]))
    }
    const [cmp, vs] = [(a: B, b: B) => dc(a[2], b[2]) || dc(a[1], b[1]), Object.values(bk)]
    const ex = (df.clear(), vs.length > 512 ? vs.sort(cmp).slice(0, vs.length - 512) : [])
    const ev = ex.filter((e) => (prot(e[0]) ? (df.add(e[0]), false) : (rm.push(e[1]), true)))
    const rmL = (await ul(d, rm), (k: string) => !prot(k) && (!leg.v.has(k) || mrk.v[1].has(k)))
    ev.forEach(([k]) => void (mrk.v[0].delete(k), rmL(k) && latched?.delete(k)))
    const up = ([k, n, g]: B, c = mrk.v[0].get(k)) =>
      void (c && c !== n && hi(n, g, c, v2Split(c, dec)![1]) && mrk.v[0].set(k, n))
    vs.forEach((e) => up(e))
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
  const save = async (d: string, f: string, k: string, op: Op, chk: boolean) => {
    const [enc, o] = [b32Enc(k), { recursive: true, mode: 0o700 }]
    const mk = (p: string, c?: (x: unknown) => unknown) =>
      fsp.mkdir(d, o).then(() => fsp.open(p, 'wx', 0o600).then((h) => h.close(), c))
    if (op === 'unlatch') {
      const ms = (await ls(d)).filter((n) => n.startsWith(`${enc}.`) && v2Split(n)?.[0] === k)
      const inL = (await ul(d, ms), leg.v.has(k) || (await readLeg(f, k)))
      return (void (inL && (await mk(join(d, `${enc}.off`), noEx))), inL)
    }
    const [cur, ex] = [mrk.v[0].get(k), (n: string) => fsp.access(join(d, n)).then(() => 1, noEnt)]
    if (chk && (cur ? await ex(cur) : leg.v.has(k) && !(await ex(`${enc}.off`)))) {
      return ''
    }
    const s = (await ul(d, [`${enc}.off`]), (lastSeq = Math.max(Date.now(), ++lastSeq)))
    const nm = `${enc}.${s.toString(16).padStart(14, '0')}-${crypto.randomBytes(4).toString('hex')}.v2`
    return (await mk(join(d, nm)), nm)
  }
  const enqueue = (k: string, op: Op, left = RETRY_MS.length, chk = false): void => {
    let [e, tr]: [OpE, boolean] = [{ p: Promise.resolve(), op }, false]
    const ok = (r: string | boolean) => {
      const [cur, add, v2, t] = [ops.get(k) === e, op === 'latch', ...mrk.v]
      const [had, nm] = [add ? v2.has(k) : v2.delete(k), typeof r === 'string' ? r : '']
      void (cur && clr(k), add ? nm && (v2.set(k, nm), t.delete(k)) : r && t.add(k))
      void (cnt !== null && (!add || nm) && (cnt = Math.max(0, cnt + (add ? +!had : -+had))))
      tr = Boolean(add && nm && (tp || (cnt ?? 512) >= MAX_LATCHED_HOSTS || ++writes >= 32))
    }
    const err = (x: unknown) =>
      void (warn('save', x), ops.get(k) === e && (fail.set(k, op), retry(k, left)))
    const run = () => (filePath && dir ? save(dir, filePath, k, op, chk) : false)
    const p = (clr(k, 0), ops.get(k)?.p ?? Promise.resolve()).then(run).then(ok, err)
    const f = () =>
      void (ops.get(k) === e && ops.delete(k), (tr || (!prot(k) && df.delete(k))) && trim())
    ops.set(k, ((e.p = p.finally(f)), e))
  }
  const mutate = (raw: string, op: Op) => {
    const [k, add, mem] = [norm(raw), op === 'latch', filePath ? latched : (latched ??= new Set())]
    const [cur, hasM] = k ? [ops.get(k)?.op, (mem ?? mrk.v[0]).has(k)] : [undefined, false]
    const chg = !k ? false : !mem ? true : add ? (mem.add(k), !hasM) : mem.delete(k) || !!filePath
    const warm = Boolean(k && add && hasM && !cur && !fail.has(k))
    const go = filePath && dir && cur !== op && (chg || warm || (k && fail.get(k) === op) || cur)
    void (k && go && (fail.get(k) !== op && clr(k), enqueue(k, op, RETRY_MS.length, warm)))
  }
  return {
    // Why re-read: the other process (desktop or CLI) may have latched the host since.
    hydrate: async () => {
      load()
      void (!disposed && (mrk.v[2] || mrk.v[0].size > MAX_LATCHED_HOSTS) && trim())
    },
    // Why never null: the file read is synchronous, so the answer is always known.
    isLatched: (hostPublicKeyB64) => (latched ?? load()).has(hostPublicKeyB64),
    latch: (k) => mutate(k, 'latch'),
    unlatch: (k) => mutate(k, 'unlatch'),
    flush: async (stop = false) => {
      for (void (stop && ((disposed = true), stopT(), rq.clear())); ops.size || tp;) {
        await Promise.allSettled([...Array.from(ops.values(), (e) => e.p), tp])
      }
    }
  }
}
const fpOf = (s: fs.BigIntStats, isDir: boolean, p: string): string | Err =>
  s.isDirectory() !== isDir
    ? { error: new Error(`Unexpected file type at ${p}`) }
    : `${s.dev}:${s.ino}:${s.size}:${s.mode & 0o7777n}:${s.ctimeNs}:${s.mtimeNs}:${s.birthtimeNs}`
const empL = (): Src<Set<string>> => ({ fp: null, v: new Set() })
function mkDec(c: Record<string, string | null> = Object.create(null)) {
  return (s: string) => (s in c ? c[s] : (c[s] = b32Dec(s)))
}
const readMarkers = (dir: string) =>
  tryE(() => {
    const [m, dec] = [empM(), mkDec()]
    const bg: Record<string, string> = Object.create(null)
    for (const n of fs.readdirSync(dir)) {
      const [p, o] = [v2Split(n, dec), n.endsWith('.off') ? dec(n.slice(0, -4)) : null]
      const [k, g, prev] = p ? [p[0], p[1], m[0].get(p[0])] : ['', '', undefined]
      void (k ? prev && (m[2] = true) : o && m[1].add(o))
      void (k && (!prev || hi(n, g, prev, bg[k])) && (m[0].set(k, n), (bg[k] = g)))
    }
    return m
  }, empM())
function v2Split(n: string, dec = b32Dec): [string, string] | null {
  const b = n.endsWith('.v2') ? n.slice(0, -3) : ''
  const [i, r] = [b.indexOf('.'), b.includes('.') ? b.slice(b.indexOf('.') + 1) : '']
  const k = b && (i === -1 || /^[0-9a-z-]+$/.test(r)) ? dec(i === -1 ? b : b.slice(0, i)) : null
  return k ? [k, `${+/^[0-9a-f]{14}-[0-9a-f]{8}$/.test(r)}:${r}`] : null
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
const empM = (): [Map<string, string>, Set<string>, boolean] => [new Map(), new Set(), false]
const [BI, dc] = [{ bigint: true }, (a: string, b: string) => +(a > b) - +(a < b)] as const
const hi = (n: string, g: string, o: string, og: string) => (dc(g, og) || dc(n, o)) > 0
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
