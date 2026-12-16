import { iterateNulDelimitedFields } from '../commands/nul-delimited-fields'
import { decodeGitCQuotedPath } from '../paths/git-cquoted-path'
import type { GitWorktreeInfo } from '../../worktree/types'

const utf8Encoder = new TextEncoder()
const utf8Decoder = new TextDecoder()

/** Copy substrings >= 13 chars so V8 SlicedStrings don't pin the full `git worktree list` stdout in memory. */
function detachPorcelainString(value: string): string {
  if (value.length < 13) {
    return value
  }
  return utf8Decoder.decode(utf8Encoder.encode(value))
}

export function parseWorktreeList(
  output: string,
  options: { nulDelimited?: boolean } = {}
): GitWorktreeInfo[] {
  const worktrees: GitWorktreeInfo[] = []
  const blocks = options.nulDelimited ? splitNulWorktreeList(output) : splitLineWorktreeList(output)

  for (const lines of blocks) {
    if (lines.length === 0) {
      continue
    }

    let path = ''
    let head = ''
    let branch = ''
    let isBare = false
    let isSparse = false
    let locked = false
    let lockReason = ''
    let prunable = false
    let prunableReason = ''

    for (const line of lines) {
      if (line.startsWith('worktree ')) {
        path = detachPorcelainString(line.slice('worktree '.length))
      } else if (line.startsWith('HEAD ')) {
        head = detachPorcelainString(line.slice('HEAD '.length))
      } else if (line.startsWith('branch ')) {
        branch = detachPorcelainString(line.slice('branch '.length))
      } else if (line === 'bare') {
        isBare = true
      } else if (line === 'sparse') {
        isSparse = true
      } else if (line === 'locked' || line.startsWith('locked ')) {
        locked = true
        const rawReason = line.slice('locked'.length).trim()
        lockReason = detachPorcelainString(
          options.nulDelimited ? rawReason : decodeGitCQuotedPath(rawReason)
        )
      } else if (line === 'prunable' || line.startsWith('prunable ')) {
        // Git 2.31+ marks missing-directory registrations; ignoring prunable shows stale worktrees as live (#8389).
        prunable = true
        const rawReason = line.slice('prunable'.length).trim()
        prunableReason = detachPorcelainString(
          options.nulDelimited ? rawReason : decodeGitCQuotedPath(rawReason)
        )
      }
    }

    if (path) {
      // `git worktree list` always emits the main working tree first.
      worktrees.push({
        path,
        head,
        branch,
        isBare,
        ...(isSparse ? { isSparse } : {}),
        ...(locked ? { locked: true } : {}),
        ...(lockReason ? { lockReason } : {}),
        ...(prunable ? { prunable: true } : {}),
        ...(prunableReason ? { prunableReason } : {}),
        isMainWorktree: worktrees.length === 0
      })
    }
  }

  return worktrees
}

function* splitLineWorktreeList(output: string): Generator<string[]> {
  const separator = /\r?\n\r?\n/g
  const text = output.trim()
  let start = 0
  for (const match of text.matchAll(separator)) {
    yield text.slice(start, match.index).trim().split(/\r?\n/)
    start = match.index + match[0].length
  }
  yield text.slice(start).trim().split(/\r?\n/)
}

function* splitNulWorktreeList(output: string): Generator<string[]> {
  if (!output.includes('\0')) {
    yield* splitLineWorktreeList(output)
    return
  }

  let currentBlock: string[] = []

  for (const field of iterateNulDelimitedFields(output)) {
    if (field) {
      currentBlock.push(field)
      continue
    }
    if (currentBlock.length > 0) {
      yield currentBlock
      currentBlock = []
    }
  }

  if (currentBlock.length > 0) {
    yield currentBlock
  }
}
