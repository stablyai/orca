import { randomBytes } from 'node:crypto'
import { renameSync } from 'node:fs'
import { chmod, mkdir, open, rename, rm } from 'node:fs/promises'
import { dirname } from 'node:path'
import { writeSecureFile } from './secure-file'

const UNSUPPORTED_FSYNC_CODES = new Set(['EINVAL', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS'])
const IGNORED_DIRECTORY_FSYNC_CODES = new Set([...UNSUPPORTED_FSYNC_CODES, 'EACCES', 'EPERM'])

type SecureWriteAsyncOptions = {
  durable?: boolean
  shouldPublish?: () => boolean
  onPublished?: () => void
}

/** `writeSecureFile` without blocking the thread on the staged write or the disk. Windows creates
 *  the restricted file through a synchronous ACL addon, so it writes synchronously there. */
export async function writeSecureFileAsync(
  targetPath: string,
  contents: string,
  options: SecureWriteAsyncOptions = {}
): Promise<boolean> {
  if (process.platform === 'win32') {
    return writeSecureFile(targetPath, contents, options)
  }
  return writeStagedFile(targetPath, contents, options, renameSync)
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
        try {
          await handle.sync()
        } catch (error) {
          if (!isErrnoCodeIn(error, UNSUPPORTED_FSYNC_CODES)) {
            throw error
          }
        }
      }
    } finally {
      await handle.close()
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
    await bestEffortFsyncDirectory(dir)
  }
  return true
}

/** Flushes a directory entry off the thread; filesystems without directory fsync are skipped. */
export async function bestEffortFsyncDirectory(directory: string): Promise<void> {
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
    if (!isErrnoCodeIn(error, IGNORED_DIRECTORY_FSYNC_CODES)) {
      throw error
    }
  }
}

function isErrnoCodeIn(error: unknown, codes: ReadonlySet<string>): boolean {
  const code = error instanceof Error && 'code' in error ? error.code : undefined
  return typeof code === 'string' && codes.has(code)
}
