import { randomBytes } from 'node:crypto'
import { chmod, mkdir, open, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import {
  DEFAULT_HARDENING_CACHE_BOUNDS,
  SecurePathHardeningCache
} from './secure-path-hardening-cache'
import { mayAttemptHardening, recordHardeningOutcome } from './secure-path-hardening-retry-budget'
import {
  restrictWindowsDirectory,
  writeRestrictedWindowsFileAsync
} from './secure-path-windows-acl'

const UNSUPPORTED_DIRECTORY_FSYNC_CODES = new Set(['EINVAL', 'ENOTSUP', 'EOPNOTSUPP'])

const hardenedDirectoryPathsThisProcess = new SecurePathHardeningCache<true>(
  DEFAULT_HARDENING_CACHE_BOUNDS
)

function hardenWindowsDirectoryOnce(dirPath: string): void {
  if (hardenedDirectoryPathsThisProcess.get(dirPath) || !mayAttemptHardening(dirPath)) {
    return
  }
  hardenedDirectoryPathsThisProcess.set(dirPath, true)
  void restrictWindowsDirectory(dirPath).then((restricted) => {
    recordHardeningOutcome(dirPath, restricted)
    if (!restricted) {
      hardenedDirectoryPathsThisProcess.delete(dirPath)
    }
  })
}

async function writeModeRestrictedFileAsync(tmpFile: string, contents: string): Promise<boolean> {
  await writeFile(tmpFile, contents, { encoding: 'utf-8', mode: 0o600 })
  await chmod(tmpFile, 0o600)
  return true
}

async function fsyncPathAsync(path: string, flags: 'r' | 'r+'): Promise<void> {
  const handle = await open(path, flags)
  try {
    await handle.sync()
  } finally {
    await handle.close()
  }
}

async function bestEffortFsyncDirectoryAsync(directory: string): Promise<void> {
  if (process.platform === 'win32') {
    return
  }
  try {
    await fsyncPathAsync(directory, 'r')
  } catch (error) {
    if (
      error instanceof Error &&
      UNSUPPORTED_DIRECTORY_FSYNC_CODES.has((error as NodeJS.ErrnoException).code ?? '')
    ) {
      return
    }
    throw error
  }
}

/** Async counterpart to writeSecureFile for timer/IPC paths (use secure-file-async-write.ts when shouldPublish atomicity is needed). */
export async function writeSecureFileAsync(
  targetPath: string,
  contents: string,
  options: {
    durable?: boolean
    onPublished?: () => void
    ownerOnly?: boolean
  } = {}
): Promise<boolean> {
  const dir = dirname(targetPath)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  if (process.platform === 'win32') {
    hardenWindowsDirectoryOnce(dir)
  } else if (!hardenedDirectoryPathsThisProcess.get(dir)) {
    await chmod(dir, 0o700)
    hardenedDirectoryPathsThisProcess.set(dir, true)
  }

  const tmpFile = `${targetPath}.${process.pid}.${Date.now()}.${randomBytes(4).toString('hex')}.tmp`
  try {
    const restricted =
      process.platform === 'win32'
        ? await writeRestrictedWindowsFileAsync(tmpFile, contents, false, {
            ownerOnly: options.ownerOnly
          })
        : await writeModeRestrictedFileAsync(tmpFile, contents)
    if (options.ownerOnly && !restricted) {
      await rm(tmpFile, { force: true })
      return false
    }
    if (options.durable) {
      await fsyncPathAsync(tmpFile, process.platform === 'win32' ? 'r+' : 'r')
    }
    await rename(tmpFile, targetPath)
    options.onPublished?.()
    if (restricted) {
      recordHardeningOutcome(targetPath, true)
    }
    if (options.durable) {
      await bestEffortFsyncDirectoryAsync(dir)
    }
    return restricted
  } catch (error) {
    await rm(tmpFile, { force: true }).catch(() => {})
    throw error
  }
}
