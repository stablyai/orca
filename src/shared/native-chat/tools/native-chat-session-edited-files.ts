import type {
  AgentJournalDiffItem,
  AgentJournalItemBody,
  AgentJournalRenderItem,
  AgentJournalToolCallItem
} from '../../agent-session/journal/agent-session-journal-types'
import {
  normalizeAgentSessionEditedFiles,
  type AgentSessionEditedFile
} from '../../agent-session/lifecycle/records/agent-session-edited-files'
import { isRecord } from '../../agent-status/child-work/agent-status-child-work-value-guards'
import { companionDiffCallIdForItemId } from './native-chat-companion-diff'
import { EDIT_TOOL_NAMES } from './native-chat-diff'
import { editFilesFromToolPair } from './native-chat-edit-normalize'
import {
  editFilesFromPatchText,
  isNativeChatFileCountPath,
  nativeChatDiffChangedPaths
} from './native-chat-edit-patch-files'
import type { NativeChatTurnDiff } from './native-chat-turn-diffs'

/** Tool names that can land file edits in the journal (used for both SQL filtering and extraction). */
export const JOURNAL_EDIT_TOOL_NAMES: readonly string[] = [
  'Edit',
  'MultiEdit',
  'Write',
  'str_replace',
  'NotebookEdit',
  'apply_patch',
  'Diff',
  'exec',
  'shell',
  'local_shell',
  'exec_command',
  'shell_command',
  'write_to_file',
  'write_file',
  'replace_file_content',
  'multi_replace_file_content',
  'edit_file'
] as const

const EXTRA_DIRECT_FILE_EDIT_TOOLS = new Set([
  'NotebookEdit',
  'write_to_file',
  'write_file',
  'replace_file_content',
  'multi_replace_file_content',
  'edit_file'
])

function readNonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null
}

function directToolEditPath(input: unknown): string | null {
  if (!isRecord(input)) {
    return null
  }
  return (
    readNonEmptyString(input.file_path) ??
    readNonEmptyString(input.path) ??
    readNonEmptyString(input.notebook_path) ??
    readNonEmptyString(input.Path) ??
    readNonEmptyString(input.AbsolutePath) ??
    readNonEmptyString(input.TargetFile)
  )
}

function pathsFromDiffItem(body: AgentJournalDiffItem): string[] {
  const paths: string[] = []
  const explicitPaths = nativeChatDiffChangedPaths(body.paths)
  if (explicitPaths) {
    paths.push(...explicitPaths)
  } else if (body.path && !isNativeChatFileCountPath(body.path)) {
    paths.push(body.path)
  }
  if (!body.patch.truncated && body.patch.head) {
    const parsed = editFilesFromPatchText(body.patch.head, body.path, true, explicitPaths)
    if (parsed) {
      for (const file of parsed) {
        if (file.path && file.path !== 'file') {
          paths.push(file.path)
        }
        if (file.oldPath) {
          paths.push(file.oldPath)
        }
      }
    }
  }
  return paths
}

function pathsFromCompletedToolCall(body: AgentJournalToolCallItem): string[] {
  if (body.state !== 'completed') {
    return []
  }
  const normalized = editFilesFromToolPair({
    name: body.name,
    input: body.input,
    state: body.state,
    ...(body.output ? { result: { output: body.output.head } } : {})
  })
  if (normalized && normalized.length > 0) {
    return normalized.flatMap((file) => {
      const out: string[] = []
      if (file.path && file.path !== 'file') {
        out.push(file.path)
      }
      if (file.oldPath) {
        out.push(file.oldPath)
      }
      return out
    })
  }
  if (EXTRA_DIRECT_FILE_EDIT_TOOLS.has(body.name) || EDIT_TOOL_NAMES.has(body.name)) {
    const path = directToolEditPath(body.input)
    return path ? [path] : []
  }
  return []
}

export function extractEditedPathsFromJournalBody(body: AgentJournalItemBody): string[] {
  if (body.kind === 'diff') {
    return pathsFromDiffItem(body)
  }
  if (body.kind === 'tool-call') {
    return pathsFromCompletedToolCall(body)
  }
  return []
}

export type JournalEditedFileRow = {
  itemId: string
  observedAt: number
  body: AgentJournalItemBody
}

/**
 * Extract all landed edited files from a session's journal items, reusing the same
 * edit-normalization rules as `NativeChatTurnDiffRollup`.
 *
 * ACP emits companion `diff` rows before the owning tool call finishes; pass `uncompletedCallIds`
 * (or full tool-call rows) so pending/failed edits never count as landed.
 */
export function extractJournalEditedFiles(
  rows: readonly (
    | Pick<AgentJournalRenderItem, 'itemId' | 'observedAt' | 'body'>
    | JournalEditedFileRow
  )[],
  externalUncompletedCallIds?: ReadonlySet<string>
): AgentSessionEditedFile[] {
  const uncompletedCallIds = new Set<string>(externalUncompletedCallIds)
  for (const row of rows) {
    if (
      row.body.kind === 'tool-call' &&
      row.body.callId !== undefined &&
      row.body.state !== 'completed'
    ) {
      uncompletedCallIds.add(row.body.callId)
    }
  }
  const collected: AgentSessionEditedFile[] = []
  for (const row of rows) {
    if (row.body.kind === 'diff') {
      const ownerCallId = companionDiffCallIdForItemId(row.itemId)
      if (ownerCallId !== null && uncompletedCallIds.has(ownerCallId)) {
        continue
      }
    }
    const paths = extractEditedPathsFromJournalBody(row.body)
    const editedAt =
      typeof row.observedAt === 'number' &&
      Number.isSafeInteger(row.observedAt) &&
      row.observedAt >= 0
        ? row.observedAt
        : 0
    for (const path of paths) {
      collected.push({ path, editedAt })
    }
  }
  return normalizeAgentSessionEditedFiles(collected)
}

/** Reuse rendered `NativeChatTurnDiffRollup` turn diffs as a live edited-files source. */
export function extractTurnDiffEditedFiles(
  turnDiffs: ReadonlyMap<string, NativeChatTurnDiff>,
  editedAtByMessageId?: ReadonlyMap<string, number>,
  fallbackEditedAt = 0
): AgentSessionEditedFile[] {
  const collected: AgentSessionEditedFile[] = []
  for (const diff of turnDiffs.values()) {
    for (const file of diff.files) {
      const editedAt = editedAtByMessageId?.get(file.target.messageId) ?? fallbackEditedAt
      if (file.path && file.path !== 'file') {
        collected.push({ path: file.path, editedAt })
      }
    }
  }
  return normalizeAgentSessionEditedFiles(collected)
}
