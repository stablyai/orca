import type { ChildProcess } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import type { MarkdownDocument } from './file-document'
import { RipgrepFilenameDecoder } from '../ripgrep/ripgrep-filename-decoder'
import {
  isRipgrepMissingCwdExit,
  ripgrepMissingCwdError
} from '../ripgrep/ripgrep-process-availability'
import { abortSignalReason, waitForPromiseWithSignal } from '../concurrency/abort-signal-reason'
import { GUEST_ROOTED_PATH, resolveGitMetadataPath } from '../git/metadata/git-metadata-path'
import { parseGitdirMarkerPayload } from '../git/metadata/gitdir-marker-payload'
import { markdownDocumentFromRelativePath, isMarkdownDocumentName } from './markdown-document-paths'
import { joinSearchRoot } from '../file-search/text-search-paths'
import {
  createMarkdownDocumentListingBudget,
  retainMarkdownDocument,
  MarkdownDocumentListingCapacityError,
  MARKDOWN_DOCUMENT_LISTING_MAX_PATH_BYTES
} from './markdown-document-listing-limits'

const MARKDOWN_LISTING_TIMEOUT_MS = 15_000
export const MARKDOWN_DOCUMENT_GLOB = '*.{[mM][dD],[mM][dD][xX],[mM][aA][rR][kK][dD][oO][wW][nN]}'
const MARKDOWN_DOCUMENT_LISTING_ARGS = [
  '--files',
  '--hidden',
  // Honor the workspace's ignore files without a git repo; none from directories above it.
  '--no-require-git',
  '--no-ignore-parent',
  '--no-config',
  '--null',
  '--path-separator',
  '/',
  // Keep case variants in --glob: --iglob is applied after exclusions and can reopen hidden folders.
  // A matching --glob outranks ignore files, so they only prune directories.
  '--glob',
  MARKDOWN_DOCUMENT_GLOB,
  '--glob',
  '!**/.*/',
  '--glob',
  '**/.github/',
  '--glob',
  '!**/node_modules/',
  '.'
]

export function markdownDocumentListingArgs(ignoreFile?: string | null): string[] {
  // ripgrep reads options only before the first search path, which comes last.
  return [
    ...MARKDOWN_DOCUMENT_LISTING_ARGS.slice(0, -1),
    ...(ignoreFile ? ['--ignore-file', ignoreFile] : []),
    '.'
  ]
}

/** One time budget for the whole listing: the worktree lookup and the ripgrep collection after it. */
export function startMarkdownDocumentListingDeadline(): {
  signal: AbortSignal
  remainingMs: () => number
} {
  const startedAt = performance.now()
  return {
    signal: AbortSignal.timeout(MARKDOWN_LISTING_TIMEOUT_MS),
    remainingMs: () => MARKDOWN_LISTING_TIMEOUT_MS - (performance.now() - startedAt)
  }
}

/** --no-require-git keeps ripgrep from following a worktree's `.git` file, so name the common `info/exclude` it would miss. */
export async function resolveLinkedWorktreeExcludeFile(
  rootPath: string,
  deadline: AbortSignal,
  signal?: AbortSignal
): Promise<string | null> {
  // A stalled network or WSL path must not hold the listing past its deadline.
  const lookup = signal ? AbortSignal.any([signal, deadline]) : deadline
  // A directory, a missing or an unreadable file fails the read, which is all the checks need.
  // A read blocked in the OS cannot be cancelled, so the lookup only stops waiting for it.
  const read = (filePath: string) => waitForPromiseWithSignal(readFile(filePath, 'utf8'), lookup)
  try {
    const gitDir = resolveGitPointer(
      rootPath,
      parseGitdirMarkerPayload(await read(path.join(rootPath, '.git')))
    )
    if (!gitDir) {
      return null
    }
    const commondir = (await read(path.join(gitDir, 'commondir'))).split(/\r?\n/, 1)[0]?.trim()
    const commonDir = resolveGitPointer(gitDir, commondir)
    if (!commonDir) {
      return null
    }
    const excludeFile = path.join(commonDir, 'info', 'exclude')
    await read(excludeFile)
    return excludeFile
  } catch {
    // Any unreadable or unexpected layout leaves the listing as it is.
    return null
  }
}

/** A guest path no WSL base claims stays drive-relative on Windows, so it names nothing this can read. */
function resolveGitPointer(base: string, pointer: string | null | undefined): string | null {
  const resolved = pointer ? resolveGitMetadataPath(base, pointer) : null
  return resolved && !(process.platform === 'win32' && GUEST_ROOTED_PATH.test(resolved))
    ? resolved
    : null
}

export function collectMarkdownDocuments(
  child: ChildProcess,
  rootPath: string,
  windowsOutput = false,
  signal?: AbortSignal,
  options: {
    allowPartialListing?: boolean
    stopProcess?: () => void
    /** Time left from a shared deadline; omitted, the listing gets the full timeout on its own. */
    timeoutMs?: number
  } = {}
): Promise<MarkdownDocument[]> {
  return new Promise((resolveListing, reject) => {
    const filenameDecoder = new RipgrepFilenameDecoder((error) => finish(error), windowsOutput)
    const documents: MarkdownDocument[] = []
    const budget = createMarkdownDocumentListingBudget()
    let carry = ''
    let stderr = ''
    let settled = false
    const finish = (error?: Error): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      child.stdout?.off('data', onData)
      child.stderr?.off('data', onStderr)
      child.stdout?.off('error', onError)
      child.stderr?.off('error', onError)
      child.off('close', onClose)
      child.off('error', onError)
      // A spawn or pipe error can arrive after a timeout has already settled the listing.
      child.on('error', ignoreLateError)
      child.stdout?.on('error', ignoreLateError)
      child.stderr?.on('error', ignoreLateError)
      signal?.removeEventListener('abort', onAbort)
      carry = ''
      if (error) {
        if (child.pid !== undefined) {
          try {
            if (options.stopProcess) {
              options.stopProcess()
            } else {
              child.kill('SIGKILL')
            }
          } catch {
            // The process may have exited before the timeout or stream error arrived.
          }
        }
        documents.length = 0
        child.stdout?.resume()
        child.stderr?.resume()
        reject(error)
      } else {
        resolveListing(documents.sort((a, b) => a.relativePath.localeCompare(b.relativePath)))
      }
    }
    const onAbort = (): void => finish(abortSignalReason(signal!))
    const onError = (error: Error): void => finish(error)
    const onStderr = (chunk: string): void => {
      stderr = (stderr + chunk).slice(0, 4096)
    }
    const onData = (chunk: Buffer | string): void => {
      const decoded = filenameDecoder.decode(chunk)
      if (decoded === null) {
        return
      }
      carry += decoded
      let start = 0
      let end: number
      while ((end = carry.indexOf('\0', start)) !== -1) {
        const path = carry.slice(start, end)
        if (Buffer.byteLength(path) > MARKDOWN_DOCUMENT_LISTING_MAX_PATH_BYTES) {
          finish(new MarkdownDocumentListingCapacityError())
          return
        }
        if (!path.startsWith('./') || path.split('/').includes('..')) {
          finish(new Error('Invalid path in Markdown document listing'))
          return
        }
        if (isMarkdownDocumentName(path)) {
          const document = markdownDocumentFromRelativePath(rootPath, path.slice(2))
          if (document) {
            document.filePath = joinSearchRoot(rootPath, document.relativePath)
            try {
              retainMarkdownDocument(budget, document)
              documents.push(document)
            } catch (error) {
              finish(error instanceof Error ? error : new MarkdownDocumentListingCapacityError())
              return
            }
          }
        }
        start = end + 1
      }
      carry = carry.slice(start)
      if (Buffer.byteLength(carry) > MARKDOWN_DOCUMENT_LISTING_MAX_PATH_BYTES) {
        finish(new MarkdownDocumentListingCapacityError())
      }
    }
    const onClose = (code: number | null, signal: NodeJS.Signals | null): void => {
      if (isRipgrepMissingCwdExit(code)) {
        finish(ripgrepMissingCwdError(rootPath))
      } else if (
        signal ||
        (code !== 0 &&
          code !== 1 &&
          !(code === 2 && options.allowPartialListing && documents.length > 0))
      ) {
        finish(new Error(`Markdown document listing failed (${signal ?? code}): ${stderr.trim()}`))
      } else {
        if (!filenameDecoder.finish()) {
          return
        }
        finish(carry ? new Error('Incomplete path in Markdown document listing') : undefined)
      }
    }
    const onTimeout = (): void => finish(new Error('Markdown document listing timed out'))
    const timeoutMs = options.timeoutMs ?? MARKDOWN_LISTING_TIMEOUT_MS
    const timer = setTimeout(onTimeout, Math.max(1, timeoutMs))
    timer.unref?.()
    child.stderr?.setEncoding('utf8')
    child.stdout?.on('data', onData)
    child.stderr?.on('data', onStderr)
    child.stdout?.on('error', onError)
    child.stderr?.on('error', onError)
    child.once('error', onError)
    child.once('close', onClose)
    signal?.addEventListener('abort', onAbort, { once: true })
    if (signal?.aborted) {
      onAbort()
    }
    // A worktree lookup that stalled can leave no time for ripgrep.
    if (timeoutMs <= 0) {
      onTimeout()
    }
  })
}

function ignoreLateError(): void {}
