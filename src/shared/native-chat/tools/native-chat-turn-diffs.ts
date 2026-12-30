import type { NativeChatEditFile } from './native-chat-edit-model'
import type {
  NativeChatMessage,
  NativeChatToolCallBlock,
  NativeChatToolResultBlock
} from '../native-chat-types'
import { buildEditSummaries, normalizedToolEditFiles } from './native-chat-edit-cards'
import { companionDiffCallId } from './native-chat-companion-diff'
import type { NativeChatEditFileSummary } from './native-chat-edit-patch-files'

export type NativeChatDiffTarget = {
  messageId: string
  editKey: string
  fileIndex: number
  /** The subagent sections the row sits in, outermost first, which a reveal opens. */
  subagentSections?: readonly string[]
}

export type NativeChatDiffReveal = NativeChatDiffTarget & { requestId: number }

export type NativeChatTurnDiffEdit = {
  call: NativeChatToolCallBlock
  result: NativeChatToolResultBlock | undefined
  fileIndex: number
  target: NativeChatDiffTarget
  order: number
}

export type NativeChatTurnDiffFile = {
  path: string
  added: number
  removed: number
  truncated: boolean
  /** The turn's last edit removed the file, so there is nothing left to open. */
  deleted: boolean
  target: NativeChatDiffTarget
  edits: NativeChatTurnDiffEdit[]
}

export type NativeChatTurnDiff = {
  files: NativeChatTurnDiffFile[]
  added: number
  removed: number
  truncated: boolean
}

/** Resolve a patch only when its inline card is opened. */
export function nativeChatTurnDiffEditFile(
  edit: NativeChatTurnDiffEdit
): NativeChatEditFile | undefined {
  return normalizedToolEditFiles(edit.call, edit.result)?.[edit.fileIndex]
}

/** What an opened file shows, edit by edit: changed lines, or at least its old name or that it was cut. */
export function nativeChatTurnDiffPatches(
  file: NativeChatTurnDiffFile
): { key: string; patch: NativeChatEditFile }[] {
  return file.edits.flatMap((edit) => {
    const patch = nativeChatTurnDiffEditFile(edit)
    const { messageId, editKey } = edit.target
    return patch && (patch.lines.length > 0 || patch.oldPath || patch.truncated)
      ? [{ patch, key: `${messageId}:${editKey}:${edit.fileIndex}` }]
      : []
  })
}

export function nativeChatTurnDiffs(
  messages: readonly NativeChatMessage[],
  turnKeys: readonly (string | undefined)[],
  subagentSectionsOf?: ReadonlyMap<string, readonly string[]>,
  /** A turn only partly loaded, whose totals would read as the whole turn's. */
  partialTurnKey?: string,
  /** One key per file however an edit spells its path (relative or absolute); the raw path without it. */
  fileKey: (path: string) => string = (path) => path
): Map<string, NativeChatTurnDiff> {
  const turns = new Map<string, Map<string, NativeChatTurnDiffFile>>()
  /** The files each call's own row counted, so a Diff row repeating one does not count it again. */
  const calledFiles = new Map<string, { turnKey: string; files: NativeChatEditFileSummary[] }>()
  let editOrder = 0
  for (const [index, message] of messages.entries()) {
    const turnKey = turnKeys[index]
    if (!turnKey) {
      continue
    }
    const sections = subagentSectionsOf?.get(message.id)
    for (const [call, edit] of buildEditSummaries(message.blocks)) {
      let files = turns.get(turnKey)
      if (!files) {
        files = new Map()
        turns.set(turnKey, files)
      }
      const owner = companionDiffCallId(call)
      const called = owner === null ? undefined : calledFiles.get(owner)
      if (owner === null && call.callId !== undefined) {
        calledFiles.set(call.callId, { turnKey, files: edit.files })
      }
      for (const [fileIndex, file] of edit.files.entries()) {
        const key = fileKey(file.path)
        // A call's row without lines (a deleted file's bare section) leaves the Diff to show them.
        if (
          called?.turnKey === turnKey &&
          called.files.some(
            (counted) => counted.added + counted.removed > 0 && fileKey(counted.path) === key
          )
        ) {
          continue
        }
        const oldKey = file.oldPath ? fileKey(file.oldPath) : key
        const previous = files.get(key)
        const renamed = oldKey !== key ? files.get(oldKey) : undefined
        if (renamed) {
          files.delete(oldKey)
        }
        const target: NativeChatDiffTarget = {
          messageId: message.id,
          editKey: edit.key,
          fileIndex,
          ...(sections === undefined ? {} : { subagentSections: sections })
        }
        const entry = previous ??
          renamed ?? {
            path: file.path,
            added: 0,
            removed: 0,
            truncated: false,
            deleted: false,
            target,
            edits: []
          }
        if (renamed && previous) {
          entry.added += renamed.added
          entry.removed += renamed.removed
          entry.truncated ||= renamed.truncated
          entry.edits.push(...renamed.edits)
          entry.edits.sort((left, right) => left.order - right.order)
        }
        entry.path = file.path
        entry.added += file.added
        entry.removed += file.removed
        entry.truncated ||= file.truncated
        entry.deleted = file.changeKind === 'deleted'
        entry.target = target
        entry.edits.push({ call, result: edit.result, fileIndex, target, order: editOrder++ })
        files.set(key, entry)
      }
    }
  }
  return new Map(
    Array.from(turns, ([key, byPath]) => {
      const files = Array.from(byPath.values())
      return [
        key,
        {
          files,
          added: files.reduce((sum, file) => sum + file.added, 0),
          removed: files.reduce((sum, file) => sum + file.removed, 0),
          truncated: key === partialTurnKey || files.some((file) => file.truncated)
        }
      ]
    })
  )
}

/** The turn whose changed files wait for it to settle, on desktop and the phone alike. Work that is
 *  only the queue starting its next send (`queueSendsNext`) has already settled the turn before it. */
export function nativeChatUnsettledTurnKey(
  liveTurnKey: string | undefined,
  working: boolean,
  queueSendsNext = false
): string | undefined {
  return working && !queueSendsNext ? liveTurnKey : undefined
}

/** Files the phone card shows before "Show N more"; matches desktop's `NATIVE_CHAT_TURN_DIFF_SHOWN_FILES`. */
export const NATIVE_CHAT_TURN_DIFF_FILE_LIMIT = 5

/** Compare recorded inputs so unrelated streaming turns do not repaint existing outcome cards. */
export function sameNativeChatTurnDiff(
  left: NativeChatTurnDiff | undefined,
  right: NativeChatTurnDiff | undefined
): boolean {
  return (
    left === right ||
    (!!left &&
      !!right &&
      left.added === right.added &&
      left.removed === right.removed &&
      left.truncated === right.truncated &&
      left.files.length === right.files.length &&
      left.files.every((file, index) => {
        const other = right.files[index]!
        return (
          file.path === other.path &&
          file.added === other.added &&
          file.removed === other.removed &&
          file.truncated === other.truncated &&
          file.edits.length === other.edits.length &&
          file.edits.every((edit, editIndex) => {
            const candidate = other.edits[editIndex]!
            return (
              edit.call === candidate.call &&
              edit.result === candidate.result &&
              edit.fileIndex === candidate.fileIndex &&
              edit.target.messageId === candidate.target.messageId &&
              edit.target.editKey === candidate.target.editKey
            )
          })
        )
      }))
  )
}
