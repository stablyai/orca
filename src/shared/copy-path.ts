import type { EventEmitter } from 'node:events'
import {
  constants,
  createReadStream,
  createWriteStream,
  type BigIntStats,
  type CopyOptions
} from 'node:fs'
import { chmod, copyFile, cp, lstat, mkdir, readdir, stat, unlink, utimes } from 'node:fs/promises'
import { dirname, join, parse, resolve, sep } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { hasErrorCode } from './errors/errno-code'

type CopyPathOptions = CopyOptions &
  ({ signal?: undefined } | { signal: AbortSignal; mode?: never })

// fs.cp opens every source folder with opendir, which can crash the process on Windows when the
// open fails (#50997); there, walk folders with readdir and copy files the way fs.cp does.
export async function copyPath(
  source: string,
  destination: string,
  options?: CopyPathOptions
): Promise<void> {
  if (!options?.signal && (process.platform !== 'win32' || !options?.recursive)) {
    return cp(source, destination, options)
  }
  await copyTreeEntry(source, destination, options, true)
  options.signal?.throwIfAborted()
}

async function copyTreeEntry(
  source: string,
  destination: string,
  options: CopyPathOptions,
  isRoot: boolean
): Promise<void> {
  options.signal?.throwIfAborted()
  if (options.filter && !(await options.filter(source, destination))) {
    return
  }
  const statPath = (path: string): Promise<BigIntStats> =>
    options.dereference ? stat(path, { bigint: true }) : lstat(path, { bigint: true })
  const sourceStat = await statPath(source)
  if (
    (!sourceStat.isDirectory() && !sourceStat.isFile()) ||
    (isRoot && !sourceStat.isDirectory() && !options.signal) ||
    (sourceStat.isDirectory() && !options.recursive)
  ) {
    // Links and the root's own checks stay with fs.cp; it opens no folder for a non-folder.
    return cp(source, destination, { ...options, recursive: false, filter: undefined })
  }
  const destinationStat = await statPath(destination).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') {
      return null
    }
    throw error
  })
  if (destinationStat && isSameFile(sourceStat, destinationStat)) {
    throw copyError('ERR_FS_CP_EINVAL', 'src and dest cannot be the same', destination)
  }
  if (sourceStat.isFile()) {
    if (isRoot) {
      await mkdir(dirname(destination), { recursive: true })
    }
    return copyTreeFile(source, destination, sourceStat, destinationStat, options)
  }
  if (destinationStat && !destinationStat.isDirectory()) {
    throw copyError(
      'ERR_FS_CP_DIR_TO_NON_DIR',
      `cannot overwrite non-directory ${destination} with directory ${source}`,
      destination
    )
  }
  if (isRoot) {
    await assertNotCopyIntoSelf(source, sourceStat, destination)
  }
  // fs.cp defaults force to true.
  if (destinationStat && options.errorOnExist && options.force === false) {
    throw copyError('ERR_FS_CP_EEXIST', `${destination} already exists`, destination)
  }
  if (!destinationStat) {
    await mkdir(destination, { recursive: isRoot })
  }
  for (const name of await readdir(source)) {
    await copyTreeEntry(join(source, name), join(destination, name), options, false)
  }
  if (options.preserveTimestamps) {
    const latest = await stat(source)
    await utimes(destination, latest.atime, latest.mtime)
  }
  if (!destinationStat) {
    await chmod(destination, Number(sourceStat.mode))
  }
}

// fs.cp's onFile: overwrite unless force is false, then copy the mode (and times when asked).
async function copyTreeFile(
  source: string,
  destination: string,
  sourceStat: BigIntStats,
  destinationStat: BigIntStats | null,
  options: CopyPathOptions
): Promise<void> {
  if (destinationStat) {
    if (destinationStat.isDirectory()) {
      throw copyError(
        'ERR_FS_CP_NON_DIR_TO_DIR',
        `cannot overwrite directory ${destination} with non-directory ${source}`,
        destination
      )
    }
    if (options.force === false) {
      if (options.errorOnExist) {
        throw copyError('ERR_FS_CP_EEXIST', `${destination} already exists`, destination)
      }
      return
    }
    await unlink(destination)
  }
  const mode = Number(sourceStat.mode)
  // The destination may have appeared since lstat. Enforce no-clobber at the copy itself.
  const copyMode = (options.mode ?? 0) | (options.force === false ? constants.COPYFILE_EXCL : 0)
  try {
    await (options.signal
      ? copyFileWithSignal(source, destination, options.signal)
      : copyFile(source, destination, copyMode))
  } catch (error) {
    if (options.force !== false || !hasErrorCode(error, 'EEXIST')) {
      throw error
    }
    options.signal?.throwIfAborted()
    const racedDestination = await (
      options.dereference ? stat(destination) : lstat(destination)
    ).catch((statError: unknown) => {
      if (hasErrorCode(statError, 'ENOENT')) {
        return null
      }
      throw statError
    })
    if (racedDestination?.isDirectory()) {
      throw copyError(
        'ERR_FS_CP_NON_DIR_TO_DIR',
        `cannot overwrite directory ${destination} with non-directory ${source}`,
        destination
      )
    }
    if (options.errorOnExist) {
      throw copyError('ERR_FS_CP_EEXIST', `${destination} already exists`, destination)
    }
    return
  }
  if (options.preserveTimestamps) {
    if ((mode & 0o200) === 0) {
      await chmod(destination, mode | 0o200)
    }
    const latest = await stat(source)
    await utimes(destination, latest.atime, latest.mtime)
  }
  await chmod(destination, mode)
}

async function copyFileWithSignal(
  source: string,
  destination: string,
  signal: AbortSignal
): Promise<void> {
  signal.throwIfAborted()
  const input = createReadStream(source)
  const output = createWriteStream(destination, { flags: 'wx', mode: 0o600 })
  // Join both descriptors before callers release the lock that guards the destination.
  const closed = [input, output].map(
    (stream: EventEmitter) =>
      new Promise<void>((resolveClose) => stream.once('close', resolveClose))
  )
  try {
    await pipeline(input, output, { signal })
  } finally {
    await Promise.all(closed)
  }
}

// fs.cp's isSrcSubdir plus checkParentPaths: catches a destination reached through a junction.
export async function assertNotCopyIntoSelf(
  source: string,
  sourceStat: BigIntStats,
  destination: string
): Promise<void> {
  const intoSelf = (): Error =>
    copyError(
      'ERR_FS_CP_EINVAL',
      `cannot copy ${source} to a subdirectory of self ${destination}`,
      destination
    )
  const sourceParts = resolve(source).split(sep).filter(Boolean)
  const destinationParts = resolve(destination).split(sep).filter(Boolean)
  if (sourceParts.every((part, index) => destinationParts[index] === part)) {
    throw intoSelf()
  }
  const sourceParent = resolve(dirname(source))
  for (
    let parent = resolve(dirname(destination));
    parent !== sourceParent && parent !== parse(parent).root;
    parent = dirname(parent)
  ) {
    // A missing folder is not the source, but a higher one reached through a junction may be.
    const parentStat = await stat(parent, { bigint: true }).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') {
          return null
        }
        throw error
      }
    )
    if (parentStat && isSameFile(sourceStat, parentStat)) {
      throw intoSelf()
    }
  }
}

function isSameFile(left: BigIntStats, right: BigIntStats): boolean {
  return Boolean(right.ino && right.dev && right.ino === left.ino && right.dev === left.dev)
}

function copyError(code: string, message: string, path: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`${code}: ${message}`), { code, path, syscall: 'cp' })
}
