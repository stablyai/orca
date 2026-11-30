import { randomUUID } from 'node:crypto'
import { mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { isProcessAlive } from '../serve-supervisor/serve-bundle-coordination'
import type { OrcadTarballInstall } from './orcad-tarball-layout'

export const ORCAD_TARBALL_LOCK_FILE = '.orcad-update.lock'
export const ORCAD_TARBALL_LEASES_DIR = '.orcad-leases'

const DEFAULT_LOCK_TIMEOUT_MS = 30_000
const LOCK_RETRY_DELAY_MS = 50
const STALE_UNPARSEABLE_LOCK_MS = 60_000
const STALE_EVICT_GUARD_MS = 10_000

type InstallLockPayload = {
  pid: number
  token: string
  startedAtMs: number
}

type ReleaseLeasePayload = {
  pid: number
  releaseKey: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isErrnoCode(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code
}

function parseLockPayload(raw: string): InstallLockPayload | null {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!isRecord(parsed)) {
      return null
    }
    if (
      typeof parsed.pid !== 'number' ||
      !Number.isSafeInteger(parsed.pid) ||
      parsed.pid <= 0 ||
      typeof parsed.token !== 'string' ||
      parsed.token.length === 0 ||
      typeof parsed.startedAtMs !== 'number' ||
      !Number.isFinite(parsed.startedAtMs)
    ) {
      return null
    }
    return { pid: parsed.pid, token: parsed.token, startedAtMs: parsed.startedAtMs }
  } catch {
    return null
  }
}

function parseLeasePayload(raw: string): ReleaseLeasePayload | null {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!isRecord(parsed)) {
      return null
    }
    if (
      typeof parsed.pid !== 'number' ||
      !Number.isSafeInteger(parsed.pid) ||
      parsed.pid <= 0 ||
      typeof parsed.releaseKey !== 'string' ||
      parsed.releaseKey.length === 0
    ) {
      return null
    }
    return { pid: parsed.pid, releaseKey: parsed.releaseKey }
  } catch {
    return null
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function tryClearStaleLock(
  lockPath: string,
  checkAlive: (pid: number) => boolean
): Promise<boolean> {
  const evictPath = `${lockPath}.evict`
  let evictHandle: Awaited<ReturnType<typeof open>> | null = null
  try {
    evictHandle = await open(evictPath, 'wx', 0o600)
  } catch (error) {
    if (!isErrnoCode(error, 'EEXIST')) {
      return false
    }
    // Recover only if a prior evictor crashed mid-eviction.
    const guardInfo = await stat(evictPath).catch(() => null)
    if (guardInfo && Date.now() - guardInfo.mtimeMs >= STALE_EVICT_GUARD_MS) {
      await rm(evictPath, { force: true }).catch(() => undefined)
    }
    return false
  }
  try {
    await evictHandle.close()
    evictHandle = null
    // Re-read inside the eviction guard so a contender never unlinks a fresh owner's lock.
    const raw = await readFile(lockPath, 'utf8').catch(() => null)
    if (raw === null) {
      return true
    }
    const owner = parseLockPayload(raw)
    if (owner) {
      if (!checkAlive(owner.pid)) {
        await rm(lockPath, { force: true }).catch(() => undefined)
        return true
      }
      return false
    }
    const info = await stat(lockPath).catch(() => null)
    if (!info || Date.now() - info.mtimeMs >= STALE_UNPARSEABLE_LOCK_MS) {
      await rm(lockPath, { force: true }).catch(() => undefined)
      return true
    }
    return false
  } finally {
    if (evictHandle) {
      await evictHandle.close().catch(() => undefined)
    }
    await rm(evictPath, { force: true }).catch(() => undefined)
  }
}

/** Serialize install-root mutations (staging promotion, migration, switch, state updates, pruning) across profiles. */
export async function withOrcadInstallLock<T>(
  installRoot: string,
  fn: () => Promise<T>,
  options: {
    timeoutMs?: number
    pid?: number
    checkAlive?: (pid: number) => boolean
  } = {}
): Promise<T> {
  const lockPath = join(installRoot, ORCAD_TARBALL_LOCK_FILE)
  const timeoutMs = options.timeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS
  const pid = options.pid ?? process.pid
  const checkAlive = options.checkAlive ?? isProcessAlive
  const token = randomUUID()
  const deadline = Date.now() + timeoutMs

  for (;;) {
    try {
      const handle = await open(lockPath, 'wx', 0o600)
      try {
        await handle.writeFile(JSON.stringify({ pid, token, startedAtMs: Date.now() }), 'utf8')
      } finally {
        await handle.close()
      }
      break
    } catch (error) {
      if (!isErrnoCode(error, 'EEXIST')) {
        throw error
      }
      const cleared = await tryClearStaleLock(lockPath, checkAlive)
      if (cleared) {
        continue
      }
      if (Date.now() >= deadline) {
        throw new Error('Timed out waiting for the Orca installation update lock.')
      }
      await delay(LOCK_RETRY_DELAY_MS)
    }
  }

  try {
    return await fn()
  } finally {
    const raw = await readFile(lockPath, 'utf8').catch(() => null)
    const owner = raw ? parseLockPayload(raw) : null
    if (owner?.token === token) {
      await rm(lockPath, { force: true }).catch(() => undefined)
    }
  }
}

export function orcadReleaseLeaseKey(
  install: Pick<OrcadTarballInstall, 'layout' | 'releaseRoot'>
): string {
  return install.layout === 'flat' ? 'flat' : `releases/${basename(install.releaseRoot)}`
}

/** Record that a live process is running from this release (or flat root) so pruning and cleanup keep it intact. */
export async function acquireOrcadReleaseLease(
  install: Pick<OrcadTarballInstall, 'installRoot' | 'layout' | 'releaseRoot'>,
  pid: number = process.pid
): Promise<() => Promise<void>> {
  const leasesDir = join(install.installRoot, ORCAD_TARBALL_LEASES_DIR)
  const leasePath = join(leasesDir, `${pid}.json`)
  const tmpPath = `${leasePath}.${randomUUID().slice(0, 8)}.tmp`
  try {
    await mkdir(leasesDir, { recursive: true, mode: 0o755 })
    await writeFile(tmpPath, JSON.stringify({ pid, releaseKey: orcadReleaseLeaseKey(install) }), {
      mode: 0o644
    })
    await rename(tmpPath, leasePath)
  } catch {
    await rm(tmpPath, { force: true }).catch(() => undefined)
    return async () => undefined
  }
  let released = false
  return async () => {
    if (released) {
      return
    }
    released = true
    await rm(leasePath, { force: true }).catch(() => undefined)
  }
}

/** Return the set of release keys currently held by live processes, pruning stale leases for exited PIDs. */
export async function listLiveOrcadLeasedReleases(
  installRoot: string,
  checkAlive: (pid: number) => boolean = isProcessAlive
): Promise<Set<string>> {
  const leasesDir = join(installRoot, ORCAD_TARBALL_LEASES_DIR)
  const entries = await readdir(leasesDir).catch(() => [])
  const live = new Set<string>()
  for (const name of entries) {
    const tmpMatch = /^(\d+)\.json\.[^/]+\.tmp$/u.exec(name)
    if (tmpMatch) {
      const tmpPid = Number(tmpMatch[1])
      if (!Number.isSafeInteger(tmpPid) || tmpPid <= 0 || !checkAlive(tmpPid)) {
        await rm(join(leasesDir, name), { force: true }).catch(() => undefined)
      }
      continue
    }
    if (!name.endsWith('.json')) {
      continue
    }
    const leasePath = join(leasesDir, name)
    const raw = await readFile(leasePath, 'utf8').catch(() => null)
    if (raw === null) {
      continue
    }
    const payload = parseLeasePayload(raw)
    if (!payload || !checkAlive(payload.pid)) {
      await rm(leasePath, { force: true }).catch(() => undefined)
      continue
    }
    live.add(payload.releaseKey)
  }
  return live
}
