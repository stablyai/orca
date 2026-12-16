import { constants, type Stats } from 'node:fs'
import { open, realpath, stat, type FileHandle } from 'node:fs/promises'
import { extname, join, relative, sep } from 'node:path'
import { isBinaryBuffer } from '../file-preview/binary-buffer'
import { isPathInsideOrEqual } from '../file-access/cross-platform-path'
import { IMAGE_FILE_MIME_TYPES } from '../file-preview/image-mime-types'
import { FONT_FILE_MIME_TYPES } from '../file-preview/font-file-extensions'
import { MEDIA_FILE_MIME_TYPES } from '../file-preview/media-mime-types'
import type { RuntimeFileReadChunkResult } from '../file-content/runtime-file-read'
import {
  NodeFileReadTooLargeError,
  readNodeFileHandleWithinLimit
} from '../file-content/node-bounded-file-reader'

export const DOC_PREVIEW_PATH_AUTHORIZATION_ERROR = 'doc_preview_path_unauthorized'
export const DOC_PREVIEW_FILE_CHANGED_MESSAGE =
  'This document changed while it was loading. Reload the preview to see the latest version.'

export type DocPreviewFileTarget = {
  boundaryPath: string
  /** Additional workspace-owned boundary roots (e.g. TaskFolder folder companion sources). */
  extraBoundaryPaths?: readonly string[]
  /** Plain-folder project anchor mirrored into `boundaryPath` via TaskFolder loose-file symlinks. */
  mirroredBoundaryPath?: string
  entryPath: string
  implicitRootPath: string | null
  authorizedRootPaths: string[]
  targetPath: string
}

export type DocPreviewFileAccessRequest = DocPreviewFileTarget & {
  maxTextBytes: number
  maxBinaryBytes: number
}

export type DocPreviewFileChunkRequest = DocPreviewFileTarget & {
  /** Only a reader that streams media by range asks for it; whole-file pagers keep the size caps. */
  media?: boolean
  /** Older clients buffer every chunk, so only a streaming client can lift the entry document cap. */
  streamHtml?: boolean
}

/** One range of a preview file, with the opened file's version so a reader can refuse a rewrite mid-read. */
export type DocPreviewFileChunk = RuntimeFileReadChunkResult & {
  size: number
  mtimeMs: number
  ctimeMs: number
  /** Set for the image, font and PDF types a whole read serves as base64, and for audio/video a media reader asks for; text otherwise. */
  mimeType?: string
}

export type DocPreviewFileAccessResult = {
  content: string
  isBinary: boolean
  mimeType?: string
}

const DOC_PREVIEW_BINARY_MIME_TYPES: Record<string, string> = {
  ...IMAGE_FILE_MIME_TYPES,
  ...FONT_FILE_MIME_TYPES,
  '.pdf': 'application/pdf'
}
export const DOC_PREVIEW_MAX_TEXT_BYTES = 10 * 1024 * 1024
export const DOC_PREVIEW_MAX_BINARY_BYTES = 50 * 1024 * 1024

const OPEN_NOFOLLOW = typeof constants.O_NOFOLLOW === 'number' ? constants.O_NOFOLLOW : 0
// Nonblocking open prevents writer-less FIFOs pinning a threadpool slot before regular-file checks; regular reads are unaffected.
const OPEN_NONBLOCK = typeof constants.O_NONBLOCK === 'number' ? constants.O_NONBLOCK : 0

function authorizationError(): Error {
  return new Error(DOC_PREVIEW_PATH_AUTHORIZATION_ERROR)
}

function clampReadLimit(requested: number, maximum: number): number {
  if (!Number.isSafeInteger(requested) || requested < 0) {
    throw new RangeError('Document preview read limit must be a non-negative safe integer')
  }
  return Math.min(requested, maximum)
}

function sameFileIdentity(opened: Stats, current: Stats): boolean {
  return opened.dev === current.dev && opened.ino === current.ino
}

export function docPreviewBinaryMimeType(filePath: string): string | undefined {
  return DOC_PREVIEW_BINARY_MIME_TYPES[extname(filePath).toLowerCase()]
}

export function isDocPreviewHtmlPath(filePath: string): boolean {
  const extension = extname(filePath).toLowerCase()
  return extension === '.html' || extension === '.htm'
}

function isInsideAnyBoundary(boundaries: readonly string[], candidate: string): boolean {
  return boundaries.some((boundary) => isPathInsideOrEqual(boundary, candidate))
}

async function resolveMirroredDirectoryRoot(
  canonicalBoundary: string,
  canonicalMirroredBoundary: string | null,
  canonicalDir: string,
  allowBoundarySelf: boolean
): Promise<string | null> {
  if (!canonicalMirroredBoundary || !isPathInsideOrEqual(canonicalBoundary, canonicalDir)) {
    return null
  }
  if (canonicalDir === canonicalBoundary) {
    return allowBoundarySelf ? canonicalMirroredBoundary : null
  }
  const rel = relative(canonicalBoundary, canonicalDir)
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`)) {
    return null
  }
  const mirrored = await realpath(join(canonicalMirroredBoundary, rel)).catch(() => null)
  if (!mirrored || !isPathInsideOrEqual(canonicalMirroredBoundary, mirrored)) {
    return null
  }
  if (!allowBoundarySelf && mirrored === canonicalMirroredBoundary) {
    return null
  }
  return mirrored
}

export async function openAuthorizedDocPreviewTarget(
  request: DocPreviewFileTarget
): Promise<{ handle: FileHandle; canonicalTarget: string; stats: Stats }> {
  const [
    canonicalBoundary,
    canonicalMirroredRaw,
    canonicalEntry,
    canonicalTarget,
    canonicalImplicitRoot
  ] = await Promise.all([
    realpath(request.boundaryPath),
    request.mirroredBoundaryPath
      ? realpath(request.mirroredBoundaryPath).catch(() => null)
      : Promise.resolve(null),
    realpath(request.entryPath),
    realpath(request.targetPath),
    request.implicitRootPath === null ? Promise.resolve(null) : realpath(request.implicitRootPath)
  ])
  const canonicalMirroredBoundary =
    canonicalMirroredRaw && canonicalMirroredRaw !== canonicalBoundary ? canonicalMirroredRaw : null
  const extraResolved = await Promise.all(
    (request.extraBoundaryPaths ?? []).map((root) => realpath(root).catch(() => null))
  )
  const canonicalExtraBoundaries = [...new Set(extraResolved)].filter(
    (root): root is string =>
      root !== null && root !== canonicalBoundary && root !== canonicalMirroredBoundary
  )
  const canonicalBoundaries = [
    canonicalBoundary,
    ...(canonicalMirroredBoundary ? [canonicalMirroredBoundary] : []),
    ...canonicalExtraBoundaries
  ]
  const implicitRootExclusions = new Set([
    canonicalBoundary,
    ...(canonicalMirroredBoundary ? [canonicalMirroredBoundary] : [])
  ])
  const canonicalAuthorizedRoots = await Promise.all(
    request.authorizedRootPaths.map((root) => realpath(root))
  )
  const [mirroredImplicitRoot, ...mirroredAuthorizedRoots] = await Promise.all([
    canonicalImplicitRoot === null
      ? Promise.resolve(null)
      : resolveMirroredDirectoryRoot(
          canonicalBoundary,
          canonicalMirroredBoundary,
          canonicalImplicitRoot,
          false
        ),
    ...canonicalAuthorizedRoots.map((root) =>
      resolveMirroredDirectoryRoot(canonicalBoundary, canonicalMirroredBoundary, root, true)
    )
  ])
  const effectiveImplicitRoots = [
    ...(canonicalImplicitRoot !== null ? [canonicalImplicitRoot] : []),
    ...(mirroredImplicitRoot !== null ? [mirroredImplicitRoot] : [])
  ]
  const effectiveAuthorizedRoots = [
    ...canonicalAuthorizedRoots,
    ...mirroredAuthorizedRoots.filter((root): root is string => root !== null)
  ]

  const entryAuthorized =
    isInsideAnyBoundary(canonicalBoundaries, canonicalEntry) && canonicalTarget === canonicalEntry
  const implicitRootAuthorized = effectiveImplicitRoots.some(
    (root) =>
      !implicitRootExclusions.has(root) &&
      isInsideAnyBoundary(canonicalBoundaries, root) &&
      isPathInsideOrEqual(root, canonicalTarget)
  )
  const explicitRootAuthorized = effectiveAuthorizedRoots.some(
    (root) =>
      isInsideAnyBoundary(canonicalBoundaries, root) && isPathInsideOrEqual(root, canonicalTarget)
  )
  if (
    !isInsideAnyBoundary(canonicalBoundaries, canonicalTarget) ||
    (!entryAuthorized && !implicitRootAuthorized && !explicitRootAuthorized)
  ) {
    throw authorizationError()
  }

  const handle = await open(canonicalTarget, constants.O_RDONLY | OPEN_NOFOLLOW | OPEN_NONBLOCK)
  try {
    const [openedStats, currentCanonicalTarget, currentTargetStats] = await Promise.all([
      handle.stat(),
      realpath(canonicalTarget),
      stat(canonicalTarget)
    ])
    if (
      !openedStats.isFile() ||
      currentCanonicalTarget !== canonicalTarget ||
      !sameFileIdentity(openedStats, currentTargetStats)
    ) {
      throw authorizationError()
    }
    return { handle, canonicalTarget, stats: openedStats }
  } catch (error) {
    await handle.close()
    throw error
  }
}

/** Canonicalizes, authorizes, opens, and reads on the filesystem's execution host. */
export async function readAuthorizedDocPreviewFile(
  request: DocPreviewFileAccessRequest
): Promise<DocPreviewFileAccessResult> {
  const { handle, canonicalTarget } = await openAuthorizedDocPreviewTarget(request)
  try {
    const mimeType = docPreviewBinaryMimeType(canonicalTarget)
    const { buffer } = await readNodeFileHandleWithinLimit(
      handle,
      mimeType
        ? clampReadLimit(request.maxBinaryBytes, DOC_PREVIEW_MAX_BINARY_BYTES)
        : clampReadLimit(request.maxTextBytes, DOC_PREVIEW_MAX_TEXT_BYTES)
    )
    if (mimeType) {
      return { content: buffer.toString('base64'), isBinary: true, mimeType }
    }
    return isBinaryBuffer(buffer)
      ? { content: '', isBinary: true }
      : { content: buffer.toString('utf8'), isBinary: false }
  } catch (error) {
    if (error instanceof NodeFileReadTooLargeError) {
      throw new Error('file_too_large')
    }
    throw error
  } finally {
    await handle.close()
  }
}

/** Every range is authorized independently, including streamed files. */
export async function readAuthorizedDocPreviewFileChunk(
  request: DocPreviewFileChunkRequest,
  offset: number,
  length: number
): Promise<DocPreviewFileChunk> {
  const { handle, canonicalTarget, stats } = await openAuthorizedDocPreviewTarget(request)
  try {
    const mediaMimeType = request.media
      ? MEDIA_FILE_MIME_TYPES[extname(canonicalTarget).toLowerCase()]
      : undefined
    const mimeType = mediaMimeType ?? docPreviewBinaryMimeType(canonicalTarget)
    const streamHtml =
      request.streamHtml &&
      request.targetPath === request.entryPath &&
      isDocPreviewHtmlPath(canonicalTarget)
    if (
      !mediaMimeType &&
      !streamHtml &&
      stats.size > (mimeType ? DOC_PREVIEW_MAX_BINARY_BYTES : DOC_PREVIEW_MAX_TEXT_BYTES)
    ) {
      throw new Error('file_too_large')
    }
    const buffer = Buffer.alloc(Math.min(length, Math.max(0, stats.size - offset)))
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset)
    // Why: the reader compares versions across chunks, so a rewrite during this read must surface here.
    const after = await handle.stat()
    if (
      after.size !== stats.size ||
      after.mtimeMs !== stats.mtimeMs ||
      after.ctimeMs !== stats.ctimeMs
    ) {
      throw new Error(DOC_PREVIEW_FILE_CHANGED_MESSAGE)
    }
    return {
      contentBase64: buffer.subarray(0, bytesRead).toString('base64'),
      bytesRead,
      eof: offset + bytesRead >= stats.size,
      size: stats.size,
      mtimeMs: stats.mtimeMs,
      ctimeMs: stats.ctimeMs,
      ...(mimeType ? { mimeType } : {})
    }
  } finally {
    await handle.close()
  }
}
