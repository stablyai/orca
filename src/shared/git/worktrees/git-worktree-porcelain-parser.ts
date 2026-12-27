import { decodeGitCQuotedPath } from '../../text/git-cquoted-path'
import type { GitWorktreeInfo } from '../../worktree/types'

const utf8Encoder = new TextEncoder()
const utf8Decoder = new TextDecoder()
const fieldBuffer = new Uint8Array(1024)

/** Copy substrings >= 13 chars so V8 SlicedStrings don't pin the full `git worktree list` stdout in memory. */
function detachPorcelainString(value: string): string {
  if (value.length < 13) {
    return value
  }
  // UTF-8 needs at most three bytes per UTF-16 code unit, including lone surrogates.
  if (value.length * 3 > fieldBuffer.length) {
    return utf8Decoder.decode(utf8Encoder.encode(value))
  }
  const { written } = utf8Encoder.encodeInto(value, fieldBuffer)
  return utf8Decoder.decode(fieldBuffer.subarray(0, written))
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
        // Only local branches count; a HEAD on any other ref is treated as detached.
        const ref = line.slice('branch '.length)
        branch = ref.startsWith('refs/heads/') ? detachPorcelainString(ref) : ''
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

function splitLineWorktreeList(output: string): string[][] {
  return output
    .trim()
    .split(/\r?\n\r?\n/)
    .map((block) => block.trim().split(/\r?\n/))
}

function splitNulWorktreeList(output: string): string[][] {
  if (!output.includes('\0')) {
    return splitLineWorktreeList(output)
  }

  const blocks: string[][] = []
  let currentBlock: string[] = []

  for (const field of output.split('\0')) {
    if (field) {
      currentBlock.push(field)
      continue
    }
    if (currentBlock.length > 0) {
      blocks.push(currentBlock)
      currentBlock = []
    }
  }

  if (currentBlock.length > 0) {
    blocks.push(currentBlock)
  }

  return blocks
}
