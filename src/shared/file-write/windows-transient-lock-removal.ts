// Windows handles from AV/indexers/children/DLLs can briefly outlive deletion. Share bounded EBUSY/ENOTEMPTY/EPERM retries with teardown so passing tests do not fail during cleanup.

import type { RmOptions } from 'node:fs'
import { lstatSync, readdirSync, rmdirSync, rmSync, unlinkSync } from 'node:fs'
import { rm as nodeRm } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { isDefinitiveAbsence } from '../errors/definitive-filesystem-absence'

export const WINDOWS_RM_MAX_RETRIES = 8
export const WINDOWS_RM_RETRY_DELAY_MS = 150
const WINDOWS_REMOVE_PASS_DELAYS_MS = [250, 500, 1_000, 2_000]

function isTransientWindowsLockError(error: unknown): boolean {
  if (process.platform !== 'win32' || typeof error !== 'object' || error === null) {
    return false
  }
  const code = 'code' in error && typeof error.code === 'string' ? error.code : undefined
  if (code && ['EBUSY', 'ENOTEMPTY', 'EPERM'].includes(code)) {
    return true
  }
  const message = 'message' in error && typeof error.message === 'string' ? error.message : ''
  return /directory not empty|resource busy|operation not permitted/i.test(message)
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

type PendingRemoval = { path: string; remove?: (path: string) => void }

/** A stack, not recursion, so a deep tree can't overflow; entries that are already gone count as removed. */
function removeWindowsTree(root: string): void {
  const pending: PendingRemoval[] = [{ path: root }]
  for (let next = pending.pop(); next; next = pending.pop()) {
    const { path, remove } = next
    try {
      if (remove) {
        remove(path)
      } else if (!lstatSync(path).isDirectory()) {
        unlinkSync(path)
      } else {
        const entries = readdirSync(path, { withFileTypes: true })
        if (!lstatSync(path).isDirectory()) {
          // An empty folder became a junction just before it was listed; these are not its entries.
          pending.push({ path })
          continue
        }
        pending.push({ path, remove: rmdirSync })
        for (const entry of entries) {
          const child = join(path, entry.name)
          pending.push({ path: child, remove: entry.isFile() ? unlinkSync : undefined })
        }
      }
    } catch (error) {
      if (!isDefinitiveAbsence(error)) {
        throw error
      }
    }
  }
}

/**
 * Recursive sync delete, one attempt. Electron's own `rmSync` (libc++ `remove_all`) deletes the files
 * behind a Windows junction, so there each link, file and emptied folder is removed on its own.
 */
export function removeTreeKeepingLinkTargetsSync(path: string): void {
  // Bun on Windows empties the cwd for rm('') (oven-sh/bun#47420); match Node's no-op.
  if (path === '') {
    return
  }
  if (process.platform === 'win32') {
    removeWindowsTree(path)
  } else {
    rmSync(path, { recursive: true, force: true })
  }
}

/** The same delete; a transient Windows lock repeats the whole walk. */
export function removeTreeSync(targetPath: string): void {
  for (let attempt = 1; ; attempt += 1) {
    try {
      removeTreeKeepingLinkTargetsSync(targetPath)
      return
    } catch (error) {
      if (attempt > WINDOWS_RM_MAX_RETRIES || !isTransientWindowsLockError(error)) {
        throw error
      }
      sleepSync(attempt * WINDOWS_RM_RETRY_DELAY_MS)
    }
  }
}

type AsyncRm = (path: string, options: RmOptions) => Promise<void>

/** Recursive async delete; a transient Windows lock repeats the whole pass from one bounded budget. */
export async function removeTree(
  targetPath: string,
  options: { rm?: AsyncRm; signal?: AbortSignal } = {}
): Promise<void> {
  // Same Bun rm('') cwd wipe as removeTreeKeepingLinkTargetsSync.
  if (targetPath === '') {
    return
  }
  const rm = options.rm ?? nodeRm
  const passDelays = process.platform === 'win32' ? WINDOWS_REMOVE_PASS_DELAYS_MS : []
  for (let attempt = 0; ; attempt += 1) {
    options.signal?.throwIfAborted()
    try {
      // Never `maxRetries` here: async rm retries each nested entry and never stops siblings,
      // so one held-open file multiplies the work at every directory level.
      await rm(targetPath, { recursive: true, force: true })
      return
    } catch (error) {
      if (attempt >= passDelays.length || !isTransientWindowsLockError(error)) {
        throw error
      }
    }
    // A pass in flight cannot be cancelled; abort is honored between passes.
    await delay(passDelays[attempt], undefined, { signal: options.signal })
  }
}
