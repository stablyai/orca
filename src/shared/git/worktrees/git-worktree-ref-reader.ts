import { constants } from 'node:fs'
import { lstat, open, readlink, type FileHandle } from 'node:fs/promises'
import path from 'node:path'
import { waitForPromiseWithSignal } from '../../concurrency/abort-signal-reason'
import { isDefinitiveAbsence } from '../../errors/definitive-filesystem-absence'

const MAX_REF_FILE_BYTES = 4096
const MAX_UPDATE_REFS_BYTES = 256 * 1024
const NO_FOLLOW_FLAG = constants.O_NOFOLLOW
const STRICT_UTF8_DECODER = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

export const COMMIT_ID_PATTERN = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i
export const UNRESOLVED_HEAD_REF = 'ref: refs/heads/.invalid'

export type AdminRefReadResult =
  | { kind: 'missing'; directory?: true }
  | { kind: 'value'; value: string }
  | { kind: 'unresolved'; invalidEncoding?: true }

function decodeStrictUtf8(bytes: Uint8Array): string | null {
  try {
    return STRICT_UTF8_DECODER.decode(bytes)
  } catch {
    return null
  }
}

export function parseSymrefTarget(value: string): string | null {
  if (!value.startsWith('ref: ') || value === UNRESOLVED_HEAD_REF) {
    return null
  }
  const ref = value.slice('ref: '.length)
  return ref.startsWith('refs/') && isSafeRelativeRefPath(ref) ? ref : null
}

export async function tryReadOrFallback<T>(
  work: () => Promise<T>,
  signal: AbortSignal | undefined,
  onError: T
): Promise<T> {
  try {
    return await work()
  } catch (error) {
    if (isAbortedError(error, signal)) {
      throw error
    }
    return onError
  }
}

export function trimGitSpace(text: string): string {
  return text.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, '')
}

function normalizeGitHeadText(text: string): string {
  const trimmed = trimGitSpace(text)
  const target = trimmed.startsWith('ref:') ? trimGitSpace(trimmed.slice('ref:'.length)) : ''
  return target && !/[ \t\n\r]/.test(target) ? `ref: ${target}` : trimmed
}

export function isSafeRelativeRefPath(ref: string): boolean {
  if (
    !ref ||
    ref.startsWith('/') ||
    ref.endsWith('/') ||
    ref.includes('\\') ||
    ref.includes('\0')
  ) {
    return false
  }
  return ref
    .split('/')
    .every((segment) => segment.length > 0 && segment !== '.' && segment !== '..')
}

export function isAbortedError(error: unknown, signal?: AbortSignal): boolean {
  return signal?.aborted === true || (error instanceof Error && error.name === 'AbortError')
}

function getFsErrorCode(error: unknown): unknown {
  return typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
}

export async function runBoundedWhile<T>(
  items: readonly T[],
  limit: number,
  shouldStop: () => boolean,
  fn: (item: T) => Promise<void>
): Promise<void> {
  if (items.length === 0 || shouldStop()) {
    return
  }
  let next = 0
  let failure: { error: unknown } | undefined
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (!failure && !shouldStop() && next < items.length) {
        const item = items[next++]
        try {
          await fn(item)
        } catch (error) {
          failure ??= { error }
        }
      }
    })
  )
  if (failure) {
    throw failure.error
  }
}

type OperationMarker =
  | 'rebase-merge/head-name'
  | 'rebase-merge/update-refs'
  | 'rebase-apply/head-name'
  | 'BISECT_START'

async function readBoundedRefContent(
  filePath: string,
  extraFlags: number,
  signal?: AbortSignal,
  marker?: OperationMarker
): Promise<AdminRefReadResult> {
  signal?.throwIfAborted()
  const flags = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | extraFlags
  const openPromise = open(filePath, flags)
  let handle: FileHandle
  try {
    handle = await waitForPromiseWithSignal(openPromise, signal)
  } catch (error) {
    void openPromise.then((lateHandle) => lateHandle.close()).catch(() => {})
    throw error
  }
  try {
    const info = await waitForPromiseWithSignal(handle.stat(), signal)
    if (info.isDirectory()) {
      return { kind: 'missing', directory: true }
    }
    const limit = marker === 'rebase-merge/update-refs' ? MAX_UPDATE_REFS_BYTES : MAX_REF_FILE_BYTES
    if (!info.isFile() || info.size > limit) {
      return { kind: 'unresolved' }
    }
    const bytes = Buffer.allocUnsafe(info.size + 1)
    let total = 0
    // A short read can end on a complete update-refs record before later reservations.
    do {
      const { bytesRead } = await waitForPromiseWithSignal(
        handle.read(bytes, total, bytes.length - total, null),
        signal
      )
      if (!bytesRead) {
        break
      }
      total += bytesRead
    } while (total < (marker ? bytes.length : info.size))
    if (total !== info.size) {
      return { kind: 'unresolved' }
    }
    const text = decodeStrictUtf8(bytes.subarray(0, total))
    return text === null
      ? { kind: 'unresolved', invalidEncoding: true }
      : { kind: 'value', value: marker ? text : normalizeGitHeadText(text) }
  } finally {
    await handle.close()
  }
}

async function readAdminRefLink(
  filePath: string,
  signal?: AbortSignal
): Promise<AdminRefReadResult> {
  let rawTarget: Buffer
  try {
    rawTarget = await waitForPromiseWithSignal(readlink(filePath, { encoding: 'buffer' }), signal)
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return { kind: 'missing' }
    }
    if (isAbortedError(error, signal)) {
      throw error
    }
    return { kind: 'unresolved' }
  }
  const target = decodeStrictUtf8(rawTarget)
  if (target === null) {
    const bytes = rawTarget.toString('latin1')
    return bytes.startsWith('refs/') && isSafeRelativeRefPath(bytes)
      ? { kind: 'unresolved', invalidEncoding: true }
      : { kind: 'unresolved' }
  }
  const normalized = process.platform === 'win32' ? target.replaceAll('\\', '/') : target
  return normalized.startsWith('refs/')
    ? { kind: 'value', value: `ref: ${normalized}` }
    : { kind: 'unresolved' }
}

/** Read a Git ref or HEAD without following arbitrary symlinks or blocking on FIFOs. */
export async function readAdminRefFile(
  filePath: string,
  signal?: AbortSignal
): Promise<AdminRefReadResult> {
  signal?.throwIfAborted()
  if (NO_FOLLOW_FLAG === undefined) {
    try {
      const entry = await waitForPromiseWithSignal(lstat(filePath), signal)
      if (entry.isSymbolicLink()) {
        return await readAdminRefLink(filePath, signal)
      }
      if (entry.isDirectory()) {
        return { kind: 'missing', directory: true }
      }
      if (!entry.isFile()) {
        return { kind: 'unresolved' }
      }
    } catch (error) {
      if (isDefinitiveAbsence(error)) {
        return { kind: 'missing' }
      }
      throw error
    }
    try {
      return await readBoundedRefContent(filePath, 0, signal)
    } catch (error) {
      if (getFsErrorCode(error) === 'EISDIR') {
        return { kind: 'missing', directory: true }
      }
      if (isDefinitiveAbsence(error)) {
        return { kind: 'missing' }
      }
      throw error
    }
  }
  try {
    return await readBoundedRefContent(filePath, NO_FOLLOW_FLAG, signal)
  } catch (error) {
    const code = getFsErrorCode(error)
    if (code === 'ELOOP' || code === 'EMLINK') {
      return readAdminRefLink(filePath, signal)
    }
    if (code === 'EISDIR') {
      return { kind: 'missing', directory: true }
    }
    if (isDefinitiveAbsence(error)) {
      return { kind: 'missing' }
    }
    throw error
  }
}

export async function readGitOperationMarker(
  gitDir: string,
  marker: OperationMarker,
  signal?: AbortSignal
): Promise<string | null> {
  signal?.throwIfAborted()
  const file = path.join(gitDir, marker)
  try {
    if (!NO_FOLLOW_FLAG && !(await waitForPromiseWithSignal(lstat(file), signal)).isFile()) {
      throw new Error('Expected a regular file for a worktree reservation.')
    }
    const result = await readBoundedRefContent(file, NO_FOLLOW_FLAG ?? 0, signal, marker)
    if (result.kind !== 'value') {
      throw new Error('Cannot verify worktree operation reservations.')
    }
    return result.value
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  }
}

function updateRefsReserveAnyBranch(
  contents: string | null,
  branchNames: ReadonlySet<string>,
  foldBranch: (name: string) => string
): boolean {
  if (!contents) {
    return false
  }
  const lines = contents.split(/\r?\n/)
  if (lines.at(-1) === '') {
    lines.pop()
  }
  if (lines.length % 3 !== 0) {
    throw new Error('Cannot verify rebase update-refs branch usage.')
  }
  let reserved = false
  for (let i = 0; i < lines.length; i += 3) {
    const ref = lines[i]
    const before = lines[i + 1] ?? ''
    const after = lines[i + 2] ?? ''
    if (
      !ref ||
      !COMMIT_ID_PATTERN.test(before) ||
      !COMMIT_ID_PATTERN.test(after) ||
      before.length !== after.length
    ) {
      throw new Error('Cannot verify rebase update-refs branch usage.')
    }
    if (ref.startsWith('refs/heads/')) {
      reserved ||= branchNames.has(foldBranch(ref.slice('refs/heads/'.length)))
    }
  }
  return reserved
}

/** Check rebase and bisect reservation markers only when present in the directory listing. */
export async function isBranchReservedInGitDirEntries(
  gitDir: string,
  entries: readonly string[],
  branchNames: ReadonlySet<string>,
  foldBranch: (name: string) => string,
  signal?: AbortSignal
): Promise<boolean> {
  const lowerEntries = new Set(entries.map((name) => name.toLowerCase()))
  const hasRebaseMerge = lowerEntries.has('rebase-merge')
  const hasRebaseApply = lowerEntries.has('rebase-apply')
  const hasBisectStart = lowerEntries.has('bisect_start')
  if (!hasRebaseMerge && !hasRebaseApply && !hasBisectStart) {
    return false
  }
  const readIf = (present: boolean, marker: OperationMarker) =>
    present ? readGitOperationMarker(gitDir, marker, signal) : null
  const [rebaseMerge, updateRefs, rebaseApply, bisect] = await Promise.all([
    readIf(hasRebaseMerge, 'rebase-merge/head-name'),
    readIf(hasRebaseMerge, 'rebase-merge/update-refs'),
    readIf(hasRebaseApply, 'rebase-apply/head-name'),
    readIf(hasBisectStart, 'BISECT_START')
  ])
  const reserved = updateRefsReserveAnyBranch(updateRefs, branchNames, foldBranch)
  return (
    reserved ||
    [rebaseMerge, rebaseApply, bisect].some((marker) => {
      if (marker === null) {
        return false
      }
      // Git trims only ASCII whitespace, so a branch ending in NBSP needs trimGitSpace as well as .trim().
      const gitTrimmed = trimGitSpace(marker).replace(/^refs\/heads\//, '')
      return (
        branchNames.has(foldBranch(gitTrimmed)) ||
        branchNames.has(foldBranch(marker.trim().replace(/^refs\/heads\//, '')))
      )
    })
  )
}
