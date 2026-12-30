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
const [MAX_MARKER_ENTRIES, RETRY_MS] = [4096, [100, 300, 1000]]
const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567'
type Err = { error: unknown }
type Op = 'latch' | 'unlatch'
type Src<T> = { fp: string | null; v: T }
type Leg = Src<Set<string>>
type Tmr = ReturnType<typeof setTimeout> | null

let configured: { userDataPath: string | null; store: NodeE2EEV2HostLatchStore } | null = null

/** Persist v2-capable hosts in this profile; the desktop app and the CLI share it. */
export function configureRemoteRuntimeE2EEV2HostLatch(userDataPath: string | null): void {
  if (configured?.userDataPath === userDataPath) {
    return
  }
  void configured?.store.flush(true)
  configured = {
    userDataPath,
    store: createNodeE2EEV2HostLatchStore(
      userDataPath ? join(userDataPath, REMOTE_RUNTIME_E2EE_V2_HOSTS_FILENAME) : null
    )
  }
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
  let [diskCnt, timer, trimP]: [number | null, Tmr, Promise<void> | null] = [null, null, null]
  const [leg, uLeg] = Array.from({ length: 2 }, (): Leg => ({ fp: null, v: new Set() }))
  const mrk: Src<readonly [Set<string>, Set<string>]> = { fp: null, v: [new Set(), new Set()] }
  const [ops, keepT] = [new Map<string, { p: Promise<void>; op: Op }>(), new Set<string>()]
  const [fail, retryQ] = [new Map<string, Op>(), new Map<string, number>()]
  const stopT = () => void (timer && (clearTimeout(timer), (timer = null)))
  const dropR = (k: string) => void (retryQ.delete(k) && !retryQ.size && stopT())
  const clearF = (k: string) => void (fail.delete(k), dropR(k))
  const sync = <T>(s: Src<T>, p: string, d: boolean, emp: () => T, rd: (p: string) => T | Err) => {
    const n = statFp(p, d)
    if (isErr(n) || n === s.fp) {
      return (void (isErr(n) && ((s.fp = null), warn('inspect', n.error))), false)
    }
    const v = n === 'missing' ? emp() : rd(p)
    return isErr(v) ? ((s.fp = null), warn('read', v.error), false) : ((s.fp = n), (s.v = v), true)
  }
  const load = (): Set<string> => {
    const current = latched ?? new Set<string>()
    if (filePath && dir) {
      const rdLeg = (p: string) => {
        try {
          return parseLegacy(fr.readNodeFileSyncWithinLimit(p, MAX_FILE_BYTES).buffer.toString())
        } catch (e) {
          return code(e) === 'ENOENT' ? new Set<string>() : { error: e }
        }
      }
      const cL = sync(leg, filePath, false, () => new Set(), rdLeg)
      const cM = sync(mrk, dir, true, () => [new Set(), new Set()] as const, readMarkers)
      void (cM && ([diskCnt, writes] = [mrk.v[0].size, 0]))
      if (!latched || cL || cM) {
        current.clear()
        mrk.v[0].forEach((k) => current.add(k))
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
  const trim = (key?: string) => {
    if (!dir || (key && keepCap(keepT, key), trimP)) {
      return void (trimP && (trimAgain = true))
    }
    const step = async (): Promise<void> => {
      const s = new Set(keepT)
      const b = (k: string) => s.has(k) || ops.get(k)?.op === 'latch' || fail.get(k) === 'latch'
      const [del, cnt] = await ((trimAgain = (keepT.clear(), false)), trimExcess(dir, b))
      const rm = (k: string) => !b(k) && (!leg.v.has(k) || mrk.v[1].has(k)) && latched?.delete(k)
      del.forEach((k) => void (mrk.v[0].delete(k), rm(k)))
      return (([diskCnt, writes] = [cnt, 0]), trimAgain ? step() : undefined)
    }
    const done = (e?: unknown) => void (e && warn('trim', e), (trimP = null))
    trimP = step().then(() => done(), done)
  }
  const enqueue = (k: string, op: Op, left = RETRY_MS.length): void => {
    let p!: Promise<void>
    const ok = (off: boolean) => {
      const [add, v2, t] = [(void (ops.get(k)?.p === p && clearF(k)), op === 'latch'), ...mrk.v]
      const had = add ? v2.has(k) : v2.delete(k)
      void (add ? (v2.add(k), t.delete(k)) : off && t.add(k))
      void (diskCnt !== null && (diskCnt = Math.max(0, diskCnt + (add ? +!had : -+had))))
      const due = trimP !== null || diskCnt === null || diskCnt >= MAX_LATCHED_HOSTS
      void (add && (due || ++writes >= 32) && trim(k))
    }
    const err = (e: unknown) =>
      void (warn('save', e), ops.get(k)?.p === p && (fail.set(k, op), retry(k, left)))
    p = (dropR(k), ops.get(k)?.p ?? Promise.resolve())
      .then(() => (filePath && dir ? persistKey(dir, filePath, k, op, leg, uLeg) : false))
      .then(ok, err)
      .finally(() => void (ops.get(k)?.p === p && ops.delete(k)))
    ops.set(k, { p, op })
  }
  const mutate = (raw: string, op: Op) => {
    const [k, add, mem] = [norm(raw), op === 'latch', filePath ? latched : (latched ??= new Set())]
    const chg = k ? (mem ? (add ? !mem.has(k) : mem.delete(k) || Boolean(filePath)) : true) : false
    const cur = k ? (void (add && mem?.add(k)), ops.get(k)?.op) : undefined
    if (filePath && dir && k && cur !== op && (chg || fail.get(k) === op || cur)) {
      void (fail.get(k) !== op && clearF(k), enqueue(k, op))
    }
  }
  return {
    // Why re-read: the other process (desktop or CLI) may have latched the host since.
    hydrate: async () => {
      load()
      void (!disposed && mrk.v[0].size > MAX_LATCHED_HOSTS && trim())
    },
    // Why never null: the file read is synchronous, so the answer is always known.
    isLatched: (hostPublicKeyB64) => (latched ?? load()).has(hostPublicKeyB64),
    latch: (k) => mutate(k, 'latch'),
    unlatch: (k) => mutate(k, 'unlatch'),
    flush: async (stop = false) => {
      for (void (stop && ((disposed = true), stopT(), retryQ.clear())); ops.size || trimP;) {
        await Promise.allSettled([...Array.from(ops.values(), (e) => e.p), trimP])
      }
    }
  }
}
async function persistKey(dir: string, file: string, k: string, op: Op, leg: Leg, uLeg: Leg) {
  const [fsp, enc, add] = [fs.promises, b32Enc(k), op === 'latch']
  const [v2, off] = [join(dir, `${enc}.v2`), join(dir, `${enc}.off`)]
  const touch = (p: string) => fsp.open(p, 'wx', 0o600).then((h) => h.close(), ign('EEXIST'))
  const mk = (p: string) => fsp.mkdir(dir, { recursive: true, mode: 0o700 }).then(() => touch(p))
  await fsp.unlink(add ? off : v2).catch(ign('ENOENT'))
  const inLeg = add ? false : leg.v.has(k) || (await readLegacyAsync(file, k, leg, uLeg))
  return (void ((add || inLeg) && (await mk(add ? v2 : off))), inLeg)
}
async function readLegacyAsync(file: string, k: string, leg: Leg, uLeg: Leg): Promise<boolean> {
  const s = await fs.promises.stat(file, { bigint: true }).catch(ign('ENOENT'))
  const fp = s ? fpOf(s, false, file) : 'missing'
  if (!isErr(fp) && (fp === 'missing' || fp === leg.fp || fp === uLeg.fp)) {
    return fp !== 'missing' && (fp === leg.fp ? leg.v : uLeg.v).has(k)
  }
  const rd = () => fr.readNodeFileWithinLimit(file, MAX_FILE_BYTES).catch(ign('ENOENT'))
  const got = isErr(fp) ? fp : await rd()
  const r = isErr(got) ? got : got ? parseLegacy(got.buffer.toString()) : new Set<string>()
  if (isErr(r)) {
    throw r.error
  }
  return (void (got && !isErr(fp) && ([uLeg.fp, uLeg.v] = [fp, r])), r.has(k))
}
async function trimExcess(dir: string, blocked: (k: string) => boolean) {
  const [fsp, items] = [fs.promises, Array<readonly [string, string, bigint]>()]
  const v2: (readonly [string, string])[] = []
  for (const n of (await fsp.readdir(dir).catch(ign('ENOENT'))) ?? []) {
    const k = n.endsWith('.v2') ? b32Dec(n.slice(0, -3)) : null
    void (k && v2.push([n, k]))
  }
  const st = ([n, k]: readonly [string, string]) =>
    fsp.stat(join(dir, n), { bigint: true }).then((s) => [n, k, s.mtimeNs] as const, ign('ENOENT'))
  for (let i = 0; v2.length > MAX_LATCHED_HOSTS && i < v2.length; i += 32) {
    ;(await Promise.all(v2.slice(i, i + 32).map(st))).forEach((x) => void (x && items.push(x)))
  }
  const del = items
    .filter(([, k]) => !blocked(k))
    .sort((a, b) => (a[2] === b[2] ? (a[1] < b[1] ? -1 : 1) : a[2] < b[2] ? -1 : 1))
    .slice(0, Math.max(0, items.length - MAX_LATCHED_HOSTS))
  await Promise.all(del.map(([n]) => fsp.unlink(join(dir, n)).catch(ign('ENOENT'))))
  const cnt = v2.length > MAX_LATCHED_HOSTS ? items.length - del.length : v2.length
  return [del.map(([, k]) => k), cnt] as const
}
const fpOf = (s: fs.BigIntStats, isDir: boolean, p: string): string | Err =>
  s.isDirectory() !== isDir
    ? { error: new Error(`Unexpected file type at ${p}`) }
    : `${s.dev}:${s.ino}:${s.size}:${s.mode & 0o7777n}:${s.ctimeNs}:${s.mtimeNs}:${s.birthtimeNs}`
function statFp(p: string, isDir: boolean): string | Err {
  try {
    return fpOf(fs.statSync(p, { bigint: true }), isDir, p)
  } catch (e) {
    return code(e) === 'ENOENT' ? 'missing' : { error: e }
  }
}
function readMarkers(dir: string): readonly [Set<string>, Set<string>] | Err {
  try {
    const [v2, off] = [new Set<string>(), new Set<string>()]
    for (const n of fs.readdirSync(dir).slice(0, MAX_MARKER_ENTRIES)) {
      const [ext, s] = n.endsWith('.v2') ? [3, v2] : n.endsWith('.off') ? [4, off] : [0, null]
      const k = ext ? b32Dec(n.slice(0, -ext)) : null
      void (k && s?.add(k))
    }
    return [v2, off]
  } catch (e) {
    return code(e) === 'ENOENT' ? [new Set(), new Set()] : { error: e }
  }
}
function parseLegacy(raw: string): Set<string> | Err {
  try {
    const p: unknown = JSON.parse(raw)
    const h = typeof p === 'object' && p !== null && 'hosts' in p ? p.hosts : null
    const ok = Array.isArray(h) ? h.map(norm).filter((k): k is string => k !== null) : null
    return ok ? new Set(ok.slice(-MAX_LATCHED_HOSTS)) : { error: new Error('Invalid latch file') }
  } catch (e) {
    return { error: e }
  }
}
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
  const out: number[] = []
  let [i, bits, val, d] = [0, 0, 0, 0]
  for (; i < enc.length && (d = BASE32.indexOf(enc[i])) >= 0; i++) {
    for (val = (val << 5) | d, bits += 5; bits >= 8; bits -= 8) {
      out.push((val >>> (bits - 8)) & 0xff)
    }
  }
  const dec =
    i === enc.length && out.length <= MAX_HOST_KEY_LENGTH ? Buffer.from(out).toString() : ''
  return dec && b32Enc(dec) === enc ? dec : null
}
const keepCap = (s: Set<string>, k: string, max = MAX_LATCHED_HOSTS) =>
  void (s.delete(k), s.size >= max && s.delete(s.values().next().value ?? k), s.add(k))
const ign = (c: string) => (e: unknown) => (code(e) === c ? undefined : Promise.reject(e))
const warn = (o: string, e: unknown) => console.warn(`[remote-runtime] Could not ${o} E2EE v2:`, e)
const norm = (k: unknown): string | null =>
  typeof k === 'string' && k.length > 0 && Buffer.byteLength(k) <= MAX_HOST_KEY_LENGTH ? k : null
const isErr = (v: unknown): v is Err => typeof v === 'object' && v !== null && 'error' in v
const code = (e: unknown) => (typeof e === 'object' && e !== null && 'code' in e ? e.code : null)
