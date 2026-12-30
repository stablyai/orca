import fs from 'node:fs'
import { join } from 'node:path'
import { readNodeFileSyncWithinLimit } from '../../../file-content/node-bounded-file-reader'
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
  let [disposed, trimAgain, retryIdx] = [false, false, 0]
  const leg: Src<Set<string>> = { fp: null, v: new Set() }
  const mrk: Src<readonly [Set<string>, Set<string>]> = { fp: null, v: [new Set(), new Set()] }
  const ops = new Map<string, { p: Promise<void>; op: Op }>()
  const [failed, keepT] = [new Map<string, Op>(), new Set<string>()]
  let [timer, trimP]: [ReturnType<typeof setTimeout> | null, Promise<void> | null] = [null, null]
  const stopT = () => void (timer && (clearTimeout(timer), (timer = null)))
  const clearF = (k: string) => void (failed.delete(k) && !failed.size && ((retryIdx = 0), stopT()))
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
          return parseLegacy(readNodeFileSyncWithinLimit(p, MAX_FILE_BYTES).buffer.toString('utf8'))
        } catch (e) {
          return code(e) === 'ENOENT' ? new Set<string>() : { error: e }
        }
      }
      const cL = sync(leg, filePath, false, () => new Set(), rdLeg)
      const cM = sync(mrk, dir, true, () => [new Set(), new Set()] as const, readMarkers)
      if (!latched || cL || cM) {
        current.clear()
        mrk.v[0].forEach((k) => current.add(k))
        leg.v.forEach((k) => void (!mrk.v[1].has(k) && current.add(k)))
        failed.forEach((o, k) => void (o === 'latch' ? current.add(k) : current.delete(k)))
        ops.forEach((e, k) => void (e.op === 'latch' ? current.add(k) : current.delete(k)))
      }
    }
    latched = current
    return current
  }
  const retry = () => {
    if (!disposed && !timer && failed.size && retryIdx < RETRY_MS.length) {
      const go = () => failed.forEach((o, k) => void (!ops.has(k) && enqueue(k, o, true)))
      timer = setTimeout(() => void ((timer = null), !disposed && go()), RETRY_MS[retryIdx++])
      timer.unref?.()
    }
  }
  const trim = (key: string) => {
    if (!dir || disposed || (keepT.add(key), trimP)) {
      return void (trimP && (trimAgain = true))
    }
    const step = async (): Promise<void> => {
      const kp = new Set(keepT)
      const b = (k: string) => kp.has(k) || ops.get(k)?.op === 'latch' || failed.get(k) === 'latch'
      trimAgain = (keepT.clear(), false)
      for (const k of await trimExcess(dir, b)) {
        mrk.v[0].delete(k)
        void (!b(k) && (!leg.v.has(k) || mrk.v[1].has(k)) && latched?.delete(k))
      }
      return trimAgain && !disposed ? step() : undefined
    }
    const done = (e?: unknown) => void (e && warn('trim', e), (trimP = null))
    trimP = step().then(() => done(), done)
  }
  const enqueue = (k: string, op: Op, fromRetry = false): void => {
    if (!filePath || !dir) {
      return
    }
    void (!fromRetry && !timer && (retryIdx = 0))
    let p!: Promise<void>
    const ok = (off: boolean) => {
      const [add, v2, t] = [(void (ops.get(k)?.p === p && clearF(k)), op === 'latch'), ...mrk.v]
      void (add ? (v2.add(k), t.delete(k)) : (v2.delete(k), off && t.add(k)))
      void (add && Math.max(v2.size, (latched?.size ?? 0) - 1) >= MAX_LATCHED_HOSTS && trim(k))
    }
    const err = (e: unknown) =>
      void (warn('save', e), ops.get(k)?.p === p && (failed.set(k, op), retry()))
    p = (ops.get(k)?.p ?? Promise.resolve())
      .then(() => persistKey(dir, filePath, k, op, leg))
      .then(ok, err)
      .finally(() => void (ops.get(k)?.p === p && ops.delete(k)))
    ops.set(k, { p, op })
  }
  const mutate = (raw: string, op: Op) => {
    const [k, add, mem] = [norm(raw), op === 'latch', filePath ? latched : (latched ??= new Set())]
    const chg = k ? (mem ? (add ? !mem.has(k) : mem.delete(k)) : true) : false
    const cur = k ? (void (add && mem?.add(k)), ops.get(k)?.op) : undefined
    if (k && cur !== op && (chg || failed.get(k) === op || cur)) {
      void (failed.get(k) && failed.get(k) !== op && clearF(k))
      enqueue(k, op)
    }
  }
  return {
    // Why re-read: the other process (desktop or CLI) may have latched the host since.
    hydrate: async () => {
      load()
    },
    // Why never null: the file read is synchronous, so the answer is always known.
    isLatched: (hostPublicKeyB64) => (latched ?? load()).has(hostPublicKeyB64),
    latch: (k) => mutate(k, 'latch'),
    unlatch: (k) => mutate(k, 'unlatch'),
    flush: async (stop = false) => {
      for (void (stop && ((disposed = true), stopT())); ops.size || trimP;) {
        await Promise.allSettled([...Array.from(ops.values(), (e) => e.p), trimP])
      }
    }
  }
}
async function persistKey(dir: string, file: string, k: string, op: Op, leg: Src<Set<string>>) {
  const [fsp, enc] = [fs.promises, b32Enc(k)]
  const [v2, off] = [join(dir, `${enc}.v2`), join(dir, `${enc}.off`)]
  const mk = async (p: string) => {
    await fsp.mkdir(dir, { recursive: true, mode: 0o700 })
    await fsp.open(p, 'wx', 0o600).then((h) => h.close(), ign('EEXIST'))
  }
  await fsp.unlink(op === 'latch' ? off : v2).catch(ign('ENOENT'))
  if (op === 'latch') {
    return (await mk(v2), false)
  }
  const s = leg.fp === null ? await fsp.stat(file).catch(ign('ENOENT')) : null
  const raw = s && s.size <= MAX_FILE_BYTES ? await fsp.readFile(file, 'utf8') : ''
  const r = leg.fp === null ? parseLegacy(raw || '{"hosts":[]}') : null
  const inLeg = leg.fp !== null ? leg.v.has(k) : Boolean(r && !isErr(r) && r.has(k))
  return (void (inLeg && (await mk(off))), inLeg)
}
async function trimExcess(dir: string, blocked: (k: string) => boolean): Promise<string[]> {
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
  return del.map(([, k]) => k)
}
function statFp(p: string, isDir: boolean): string | Err {
  try {
    const s = fs.statSync(p, { bigint: true })
    return s.isDirectory() !== isDir
      ? { error: new Error(`Unexpected file type at ${p}`) }
      : `${s.dev}:${s.ino}:${s.size}:${s.mode & 0o7777n}:${s.ctimeNs}:${s.mtimeNs}:${s.birthtimeNs}`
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
  for (let [i, bits, val, d] = [0, 0, 0, 0]; i < enc.length; i++) {
    if ((d = BASE32.indexOf(enc[i])) < 0) {
      return null
    }
    for (val = (val << 5) | d, bits += 5; bits >= 8; bits -= 8) {
      out.push((val >>> (bits - 8)) & 0xff)
    }
  }
  const dec = out.length && out.length <= MAX_HOST_KEY_LENGTH ? Buffer.from(out).toString() : ''
  return dec && b32Enc(dec) === enc ? dec : null
}
const ign = (c: string) => (e: unknown) => (code(e) === c ? undefined : Promise.reject(e))
const warn = (o: string, e: unknown) => console.warn(`[remote-runtime] Could not ${o} E2EE v2:`, e)
const norm = (k: unknown): string | null =>
  typeof k === 'string' && k.length > 0 && Buffer.byteLength(k) <= MAX_HOST_KEY_LENGTH ? k : null
const isErr = (v: unknown): v is Err => typeof v === 'object' && v !== null && 'error' in v
const code = (e: unknown) => (typeof e === 'object' && e !== null && 'code' in e ? e.code : null)
