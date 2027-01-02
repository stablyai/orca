import type {
  NativeChatBlock,
  NativeChatToolCallBlock,
  NativeChatToolResultBlock
} from '../native-chat-types'
import { editFilesFromToolPair, isEditToolName } from './native-chat-edit-normalize'
import type { NativeChatEditFile, NativeChatEditLine } from './native-chat-edit-model'
import {
  editFilesFromPatchText,
  nativeChatDiffChangedPaths,
  type NativeChatEditFileSummary
} from './native-chat-edit-patch-files'
import { pairToolBlocks } from './native-chat-tool-pairs'

/** A card's rows as unified patch text, for its copy button. */
export function nativeChatEditFilePatchText(lines: readonly NativeChatEditLine[]): string {
  return lines
    .filter((line) => line.kind !== 'gap')
    .map((line) => `${line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' '}${line.text}`)
    .join('\n')
}

// A host that shortens a long tool call ends each cut string this way and marks nothing else.
const CUT_TEXT_RE = /…(?: \(truncated\))?$/

/** A created file's own text; null when the card doesn't hold the whole file. */
export function nativeChatCreatedFileText(file: NativeChatEditFile): string | null {
  const isWholeFile =
    file.changeKind === 'added' &&
    !file.truncated &&
    file.lines.length > 0 &&
    file.lines.every((line) => line.kind === 'add') &&
    !CUT_TEXT_RE.test(file.lines.at(-1)?.text ?? '')
  return isWholeFile ? file.lines.map((line) => line.text).join('\n') : null
}

const normalizedEdits = new WeakMap<
  NativeChatBlock,
  {
    result: NativeChatBlock | undefined
    files: NativeChatEditFile[] | null
  }
>()

export function normalizedToolEditFiles(
  call: NativeChatToolCallBlock,
  result: NativeChatToolResultBlock | undefined
): NativeChatEditFile[] | null {
  const cached = normalizedEdits.get(call)
  if (cached && cached.result === result) {
    return cached.files
  }
  const files = editFilesFromToolPair({
    name: call.name,
    input: call.input,
    ...(call.state ? { state: call.state } : {}),
    ...(result
      ? {
          result: {
            output: result.output,
            isError: result.isError,
            editPatch: result.editPatch
          }
        }
      : {})
  })
  normalizedEdits.set(call, { result, files })
  return files
}

type EditCardModel = {
  editCards: Map<NativeChatBlock, { files: NativeChatEditFile[]; key: string }>
  /** Result blocks the card already speaks for, so they render no second row. */
  consumedResults: Set<NativeChatBlock>
}

/** Fold results into landed-edit cards only. Unconfirmed edits retain generic tool/error rows. */
export function buildEditCards(blocks: NativeChatBlock[]): EditCardModel {
  const editCards: EditCardModel['editCards'] = new Map()
  const consumedResults: EditCardModel['consumedResults'] = new Set()
  for (const [index, pair] of pairToolBlocks(blocks).entries()) {
    const call = pair.call
    // A failed command keeps its own row and output, even when its patch landed.
    if (!call || !isEditToolName(call.name) || pair.result?.isError) {
      continue
    }
    const files = normalizedToolEditFiles(call, pair.result)
    if (!files || files.length === 0) {
      continue
    }
    editCards.set(call, { files, key: `${call.name}:${index}` })
    if (pair.result) {
      consumedResults.add(pair.result)
    }
  }
  return { editCards, consumedResults }
}

const diffSummaries = new WeakMap<
  NativeChatBlock,
  {
    result: NativeChatBlock | undefined
    files: NativeChatEditFileSummary[] | null
  }
>()

const rowEditSummaries = new WeakMap<NativeChatBlock[], ReturnType<typeof deriveEditSummaries>>()

export function buildEditSummaries(
  blocks: NativeChatBlock[]
): ReadonlyMap<
  NativeChatToolCallBlock,
  { files: NativeChatEditFileSummary[]; key: string; result: NativeChatToolResultBlock | undefined }
> {
  let summaries = rowEditSummaries.get(blocks)
  if (!summaries) {
    summaries = deriveEditSummaries(blocks)
    rowEditSummaries.set(blocks, summaries)
  }
  return summaries
}

// Only the journal's path-only Diff envelope has counts that can be read without tool normalization.
function deriveEditSummaries(blocks: NativeChatBlock[]): Map<
  NativeChatToolCallBlock,
  {
    files: NativeChatEditFileSummary[]
    key: string
    result: NativeChatToolResultBlock | undefined
  }
> {
  const summaries = new Map<
    NativeChatToolCallBlock,
    {
      files: NativeChatEditFileSummary[]
      key: string
      result: NativeChatToolResultBlock | undefined
    }
  >()
  for (const [index, pair] of pairToolBlocks(blocks).entries()) {
    const { call, result } = pair
    if (!call || !isEditToolName(call.name)) {
      continue
    }
    const input = call.input
    const journalDiff =
      call.name === 'Diff' &&
      call.state !== 'running' &&
      call.state !== 'failed' &&
      result &&
      !result.isError &&
      !result.editPatch &&
      result.output &&
      input &&
      typeof input === 'object' &&
      'path' in input &&
      typeof input.path === 'string' &&
      Object.keys(input).every((key) => key === 'path' || key === 'paths')
        ? {
            output: result.output,
            path: input.path,
            paths: 'paths' in input ? nativeChatDiffChangedPaths(input.paths) : null
          }
        : undefined
    if (!journalDiff) {
      const files = normalizedToolEditFiles(call, result)
      if (files?.length) {
        summaries.set(call, { files, key: `${call.name}:${index}`, result })
      }
      continue
    }
    const cached = diffSummaries.get(call)
    let files = cached && cached.result === result ? cached.files : undefined
    if (files === undefined) {
      files = editFilesFromPatchText(journalDiff.output, journalDiff.path, true, journalDiff.paths)
      diffSummaries.set(call, { result, files })
    }
    if (files?.length) {
      summaries.set(call, { files, key: `${call.name}:${index}`, result })
    }
  }
  return summaries
}
