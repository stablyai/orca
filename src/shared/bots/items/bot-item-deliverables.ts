import {
  nativeChatFileDeliverableRank,
  nativeChatFileLinkKind,
  type NativeChatFileLinkKind
} from '../../native-chat/file-access/file-link-kind'
import { chatTextAttachmentName } from '../../native-chat/attachments/native-chat-text-attachment-references'
import { botItemCommentFiles } from './bot-item-comment-files'
import { botItemLinkRowsWithRecency } from './bot-item-link-rows'
import type { BotItemEvent, BotItemLinkView } from './bot-items'

const BOT_ITEM_DELIVERABLES_INLINE_MAX = 6
export const BOT_ITEM_DELIVERABLES_MOBILE_PREVIEW = 3

export type BotItemDeliverable = {
  key: string
  source: 'link' | 'attachment'
  path: string
  name: string
  kind: NativeChatFileLinkKind
}

type BotItemDeliverablesSlice = {
  primary: BotItemDeliverable
  inlineSecondary: BotItemDeliverable[]
  secondaryTotal: number
  overflowCount: number
}

/** Bounds the sticky desktop Deliverables bar to 1 primary row + a bounded single-row candidate
 *  list (`inlineSecondary`) so 1,000 linked files never mount unbounded DOM in the sticky header. */
export function botItemDeliverablesSlice(
  deliverables: readonly BotItemDeliverable[]
): BotItemDeliverablesSlice | null {
  const [primary, ...secondary] = deliverables
  if (!primary) {
    return null
  }
  const inlineSecondary = secondary.slice(0, BOT_ITEM_DELIVERABLES_INLINE_MAX)
  return {
    primary,
    inlineSecondary,
    secondaryTotal: secondary.length,
    overflowCount: Math.max(0, secondary.length - inlineSecondary.length)
  }
}

/**
 * Collects a completed item's deliverables for the top Deliverables bar:
 * 1. Linked file entries from `item.links` (HTML -> PDF -> other files, newest first per kind).
 * 2. The latest comment's `--file` attachments (HTML -> PDF -> other files), deduplicated by path.
 */
export function botItemDeliverables(
  links: readonly BotItemLinkView[],
  events: readonly BotItemEvent[],
  fallbackAttachmentName = 'File'
): BotItemDeliverable[] {
  const { rows, newestAt } = botItemLinkRowsWithRecency(links)
  const linkedFiles = rows
    .filter((row): row is Extract<typeof row, { kind: 'file' }> => row.kind === 'file')
    .map((row) => ({
      key: `link:${row.path}`,
      source: 'link' as const,
      path: row.path,
      name: row.name,
      kind: nativeChatFileLinkKind(row.path, { pathKind: 'literal' }),
      at: newestAt.get(row.key) ?? -1
    }))
    .sort(
      (a, b) =>
        nativeChatFileDeliverableRank(a.kind) - nativeChatFileDeliverableRank(b.kind) || b.at - a.at
    )
    .map(({ at: _at, ...entry }): BotItemDeliverable => entry)

  const seenPaths = new Set(linkedFiles.map((entry) => entry.path))
  let latestCommentFiles: string[] = []
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (!event || event.kind !== 'commented' || typeof event.data.text !== 'string') {
      continue
    }
    const { files } = botItemCommentFiles(event.data.text)
    if (files.length > 0) {
      latestCommentFiles = files
      break
    }
  }

  const attachments: BotItemDeliverable[] = latestCommentFiles
    .filter((path) => !seenPaths.has(path))
    .map((path, index) => ({
      key: `attachment:${path}`,
      source: 'attachment' as const,
      path,
      name: chatTextAttachmentName(path, fallbackAttachmentName),
      kind: nativeChatFileLinkKind(path, { pathKind: 'literal' }),
      index
    }))
    .sort(
      (a, b) =>
        nativeChatFileDeliverableRank(a.kind) - nativeChatFileDeliverableRank(b.kind) ||
        a.index - b.index
    )
    .map(({ index: _index, ...entry }): BotItemDeliverable => entry)

  return [...linkedFiles, ...attachments]
}
