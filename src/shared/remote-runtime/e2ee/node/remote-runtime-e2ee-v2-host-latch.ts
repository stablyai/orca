import fs from 'node:fs'
import { mkdir, open, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { readNodeFileSyncWithinLimit } from '../../../file-content/node-bounded-file-reader'
import type { PairedE2EEV2LatchStore } from '../paired-e2ee-framing-policy'

export type NodeE2EEV2HostLatchStore = PairedE2EEV2LatchStore & {
  /** Only after the host itself, over a channel keyed to its pinned key, shows it predates v2 token auth. */
  unlatch: (hostPublicKeyB64: string) => void
}

export const REMOTE_RUNTIME_E2EE_V2_HOSTS_FILENAME = 'remote-runtime-e2ee-v2-hosts.json'
const MAX_LATCHED_HOSTS = 512
const MAX_FILE_BYTES = 64 * 1024
const MAX_HOST_KEY_LENGTH = 128
const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567'
type Err = { error: unknown }
type Op = 'latch' | 'unlatch' | 'evict'

let configured: { userDataPath: string | null; store: NodeE2EEV2HostLatchStore } | null = null

/** Persist v2-capable hosts in this profile; the desktop app and the CLI share it. */
export function configureRemoteRuntimeE2EEV2HostLatch(userDataPath: string | null): void {
  if (configured?.userDataPath === userDataPath) {
    return
  }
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
  let [legFp, dirFp]: [string | null, string | null] = [null, null]
  let [legacy, disk] = [new Set<string>(), new Set<string>()]
  const ops = new Map<string, { p: Promise<void>; op: 'latch' | 'unlatch' }>()
  const failed = new Set<string>()
  const load = (): Set<string> => {
    const current = latched ?? new Set<string>()
    if (filePath && dir) {
      const [nLeg, nDir] = [statFp(filePath, false), statFp(dir, true)]
      if (isErr(nLeg)) {
        warn('inspect', nLeg.error)
      } else if (isErr(nDir)) {
        warn('inspect', nDir.error)
      } else if (!latched || nLeg !== legFp || nDir !== dirFp) {
        const leg = nLeg === 'missing' ? new Set<string>() : readLatchedHosts(filePath)
        const mrk = isErr(leg) || nDir === 'missing' ? null : readMarkers(dir)
        if (isErr(leg)) {
          warn('read', leg.error)
        } else if (mrk && isErr(mrk)) {
          warn('read', mrk.error)
        } else {
          ;[legFp, dirFp, legacy] = [nLeg, nDir, leg]
          const [v2, off] = mrk ?? [new Set<string>(), new Set<string>()]
          const keep = [...leg].filter((k) => !off.has(k))
          const next = new Set([...v2, ...keep].slice(0, MAX_LATCHED_HOSTS))
          for (const k of disk) {
            void (!next.has(k) && ops.get(k)?.op !== 'latch' && !failed.has(k) && current.delete(k))
          }
          for (const k of next) {
            if (ops.get(k)?.op !== 'unlatch') {
              const drop = !current.has(k) && current.size >= MAX_LATCHED_HOSTS
              void (drop && current.delete(current.values().next().value!))
              current.add(k)
            }
          }
          disk = next
        }
      }
    }
    latched = current
    return current
  }
  const enqueue = (k: string, op: Op): void => {
    if (!dir) {
      return
    }
    const ok = () => (failed.delete(k), void (op === 'latch' ? disk.add(k) : disk.delete(k)))
    const err = (e: unknown) => {
      warn('save', e)
      void (op === 'latch' ? failed.add(k) : failed.delete(k))
    }
    const p = (ops.get(k)?.p ?? Promise.resolve())
      .then(() => persistKey(dir, k, op, legacy.has(k)))
      .then(ok, err)
      .finally(() => void (ops.get(k)?.p === p && ops.delete(k)))
    ops.set(k, { p, op: op === 'latch' ? 'latch' : 'unlatch' })
  }
  return {
    // Why re-read: the other process (desktop or CLI) may have latched the host since.
    hydrate: async () => {
      load()
    },
    // Why never null: the file read is synchronous, so the answer is always known.
    isLatched: (hostPublicKeyB64) => (latched ?? load()).has(hostPublicKeyB64),
    latch: (hostPublicKeyB64) => {
      const key = norm(hostPublicKeyB64)
      const current = latched ?? load()
      if (!key || current.has(key)) {
        return void (key && failed.has(key) && !ops.has(key) && enqueue(key, 'latch'))
      }
      const old = current.size >= MAX_LATCHED_HOSTS ? current.values().next().value : undefined
      void (old !== undefined && (current.delete(old), failed.delete(old), enqueue(old, 'evict')))
      current.add(key)
      enqueue(key, 'latch')
    },
    unlatch: (hostPublicKeyB64) => {
      const current = load()
      if (current.delete(hostPublicKeyB64)) {
        failed.delete(hostPublicKeyB64)
        enqueue(hostPublicKeyB64, 'unlatch')
      }
    }
  }
}

async function persistKey(dir: string, key: string, op: Op, leg: boolean): Promise<void> {
  const [v2, off] = [join(dir, `${b32Enc(key)}.v2`), join(dir, `${b32Enc(key)}.off`)]
  const ign = (c: string) => (e: unknown) => (code(e) === c ? undefined : Promise.reject(e))
  const mk = async (p: string) => {
    await mkdir(dir, { recursive: true, mode: 0o700 })
    await open(p, 'wx', 0o600)
      .then((h) => h.close())
      .catch(ign('EEXIST'))
  }
  await unlink(op === 'latch' ? off : v2).catch(ign('ENOENT'))
  if (op === 'latch' || (op === 'unlatch' && leg)) {
    await mk(op === 'latch' ? v2 : off)
  }
}

function statFp(p: string, isDir: boolean): string | Err {
  try {
    const s = fs.statSync(p, { bigint: true })
    if (s.isDirectory() !== isDir) {
      return { error: new Error(`Unexpected file type at ${p}`) }
    }
    return `${s.dev}:${s.ino}:${s.size}:${s.mode & 0o7777n}:${s.ctimeNs}:${s.mtimeNs}:${s.birthtimeNs}`
  } catch (error) {
    return code(error) === 'ENOENT' ? 'missing' : { error }
  }
}

function readMarkers(dir: string): readonly [Set<string>, Set<string>] | Err {
  try {
    const [v2, off] = [new Set<string>(), new Set<string>()]
    for (const n of fs.readdirSync(dir)) {
      const [ext, s] = n.endsWith('.v2') ? [3, v2] : n.endsWith('.off') ? [4, off] : [0, null]
      const k = ext && s && s.size < MAX_LATCHED_HOSTS ? b32Dec(n.slice(0, -ext)) : null
      void (k && s?.add(k))
    }
    return [v2, off]
  } catch (error) {
    return code(error) === 'ENOENT' ? [new Set(), new Set()] : { error }
  }
}

function readLatchedHosts(filePath: string): Set<string> | Err {
  try {
    const parsed: unknown = JSON.parse(
      readNodeFileSyncWithinLimit(filePath, MAX_FILE_BYTES).buffer.toString('utf8')
    )
    const hosts =
      typeof parsed === 'object' && parsed !== null && 'hosts' in parsed ? parsed.hosts : null
    if (!Array.isArray(hosts)) {
      return { error: new Error('Invalid E2EE v2 host latch file format.') }
    }
    const valid = hosts.map(norm).filter((k): k is string => k !== null)
    return new Set(valid.slice(-MAX_LATCHED_HOSTS))
  } catch (error) {
    return code(error) === 'ENOENT' ? new Set() : { error }
  }
}

function b32Enc(key: string): string {
  let [out, bits, val] = ['', 0, 0]
  for (const b of Buffer.from(key, 'utf8')) {
    for (val = (val << 8) | b, bits += 8; bits >= 5; bits -= 5) {
      out += BASE32[(val >>> (bits - 5)) & 31]
    }
  }
  return bits > 0 ? out + BASE32[(val << (5 - bits)) & 31] : out
}

function b32Dec(enc: string): string | null {
  const out: number[] = []
  let [bits, val] = [0, 0]
  for (const ch of enc) {
    const i = BASE32.indexOf(ch)
    if (i === -1) {
      return null
    }
    for (val = (val << 5) | i, bits += 5; bits >= 8; bits -= 8) {
      out.push((val >>> (bits - 8)) & 0xff)
    }
  }
  const ok = out.length > 0 && out.length <= MAX_HOST_KEY_LENGTH
  const dec = ok ? Buffer.from(out).toString('utf8') : ''
  return dec && b32Enc(dec) === enc ? dec : null
}

const warn = (op: string, e: unknown) =>
  console.warn(`[remote-runtime] Could not ${op} E2EE v2 hosts:`, e)
const norm = (k: unknown): string | null =>
  typeof k === 'string' && k.length > 0 && Buffer.byteLength(k, 'utf8') <= MAX_HOST_KEY_LENGTH
    ? k
    : null
const isErr = (v: unknown): v is Err => typeof v === 'object' && v !== null && 'error' in v
const code = (e: unknown): unknown =>
  typeof e === 'object' && e !== null && 'code' in e ? e.code : null
