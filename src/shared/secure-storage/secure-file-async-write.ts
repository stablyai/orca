import { randomBytes } from 'node:crypto'
import { renameSync } from 'node:fs'
import { chmod, mkdir, open, rename, rm, stat, type FileHandle } from 'node:fs/promises'
import { dirname } from 'node:path'
import { retryWindowsRenameWithBackoff } from '../file-write/windows-retry-file-operations'
import {
  hardenWindowsDirectoryOnce,
  isUnsupportedFsyncError,
  recordPublishedSecureFile,
  writeSecureFile,
  type SecureFileDurability
} from './secure-file'
import { restrictWindowsFileAsync, writeRestrictedWindowsFile } from './secure-path-windows-acl'

type SecureWriteAsyncOptions = {
  durable?: SecureFileDurability
  /** Optional async gate run after staging and re-checked before each Windows compatible-mode rename retry. */
  beforePublish?: () => Promise<boolean>
  shouldPublish?: () => boolean
  onPublished?: () => void
}

/** `writeSecureFile` without blocking the thread on the staged write or the disk. Windows creates
 *  the restricted file through a synchronous ACL addon, so non-compatible modes write synchronously there. */
export async function writeSecureFileAsync(
  targetPath: string,
  contents: string,
  options: SecureWriteAsyncOptions = {}
): Promise<boolean> {
  if (process.platform === 'win32') {
    if (options.durable === 'compatible') {
      return writeWindowsStagedFileAsync(targetPath, contents, options)
    }
    if (options.beforePublish && !(await options.beforePublish())) {
      return false
    }
    return writeSecureFile(targetPath, contents, options)
  }
  return writeStagedFile(targetPath, contents, options, renameSync)
}

/** Verifies (and re-hardens if needed) that an existing file on disk is restricted to the current user without sync fs. */
export async function verifyExistingSecureFileAsync(targetPath: string): Promise<boolean> {
  if (process.platform === 'win32') {
    return restrictWindowsFileAsync(targetPath)
  }
  try {
    const before = await stat(targetPath)
    if ((before.mode & 0o077) === 0) {
      return true
    }
    await chmod(targetPath, 0o600)
    const after = await stat(targetPath)
    return (after.mode & 0o077) === 0
  } catch {
    return false
  }
}

/** POSIX only. Unconditional publication can also move the rename off the main thread. */
export async function writeDurableSecureJsonFile(
  targetPath: string,
  value: unknown
): Promise<boolean> {
  if (process.platform === 'win32') {
    return false
  }
  return writeStagedFile(targetPath, JSON.stringify(value, null, 2), { durable: true }, rename)
}

async function writeStagedFile(
  targetPath: string,
  contents: string,
  options: SecureWriteAsyncOptions,
  publish: (from: string, to: string) => void | Promise<void>
): Promise<boolean> {
  const dir = dirname(targetPath)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  await chmod(dir, 0o700)
  const tmpFile = `${targetPath}.${process.pid}.${Date.now()}.${randomBytes(4).toString('hex')}.tmp`
  try {
    const handle = await open(tmpFile, 'wx', 0o600)
    try {
      await handle.writeFile(contents, 'utf8')
      // The umask can strip bits from the mode but never add them; chmod sets exactly 0o600.
      await handle.chmod(0o600)
      if (options.durable) {
        await syncHandle(handle, tmpFile, options.durable === 'compatible')
      }
    } finally {
      await handle.close()
    }
    if (options.beforePublish && !(await options.beforePublish())) {
      await rm(tmpFile, { force: true })
      return false
    }
    if (options.shouldPublish && !options.shouldPublish()) {
      await rm(tmpFile, { force: true })
      return false
    }
    // Guarded writes publish synchronously so sign-out cannot land between check and rename.
    const pending = publish(tmpFile, targetPath)
    if (pending) {
      await pending
    }
  } catch (error) {
    await rm(tmpFile, { force: true })
    throw error
  }
  options.onPublished?.()
  if (options.durable) {
    await fsyncDirectoryAsync(dir, options.durable === 'compatible')
  }
  return true
}

async function writeWindowsStagedFileAsync(
  targetPath: string,
  contents: string,
  options: SecureWriteAsyncOptions
): Promise<boolean> {
  const dir = dirname(targetPath)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  hardenWindowsDirectoryOnce(dir)
  const tmpFile = `${targetPath}.${process.pid}.${Date.now()}.${randomBytes(4).toString('hex')}.tmp`
  try {
    const restricted = writeRestrictedWindowsFile(tmpFile, contents, false)
    // FlushFileBuffers requires a write-capable handle on Windows; await off the serving thread.
    const handle = await open(tmpFile, 'r+')
    try {
      await syncHandle(handle, tmpFile, true)
    } finally {
      await handle.close()
    }
    const published = await retryWindowsRenameWithBackoff(() => {
      if (options.shouldPublish && !options.shouldPublish()) {
        return false
      }
      renameSync(tmpFile, targetPath)
      options.onPublished?.()
      recordPublishedSecureFile(targetPath, restricted)
      return true
    }, options.beforePublish)
    if (!published) {
      await rm(tmpFile, { force: true })
      return false
    }
    return restricted
  } catch (error) {
    await rm(tmpFile, { force: true })
    throw error
  }
}

async function syncHandle(
  handle: FileHandle,
  path: string,
  allowUnsupported: boolean
): Promise<void> {
  try {
    await handle.sync()
  } catch (error) {
    if (allowUnsupported && isUnsupportedFsyncError(error)) {
      console.warn(
        `[secure-file] File sync unsupported for ${path}; continuing without flush:`,
        error
      )
      return
    }
    throw error
  }
}

/** Flushes a directory entry off the thread; filesystems without directory fsync are skipped. */
export async function bestEffortFsyncDirectory(directory: string): Promise<void> {
  return fsyncDirectoryAsync(directory, false)
}

async function fsyncDirectoryAsync(directory: string, diagnoseOnly: boolean): Promise<void> {
  if (process.platform === 'win32') {
    return
  }
  try {
    const handle = await open(directory, 'r')
    try {
      await handle.sync()
    } finally {
      await handle.close()
    }
  } catch (error) {
    if (isUnsupportedFsyncError(error)) {
      return
    }
    if (diagnoseOnly) {
      console.warn(`[secure-file] Directory sync failed after publishing to ${directory}:`, error)
      return
    }
    throw error
  }
}
