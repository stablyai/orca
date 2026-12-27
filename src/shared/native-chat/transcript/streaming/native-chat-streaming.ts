// Use status previews until transcript replies catch up; share desktop/mobile visibility to avoid duplicate bubbles.

import type { NativeChatBlock, NativeChatMessage } from '../../native-chat-types'
import { withoutNativeChatNarration } from '../row-content/native-chat-narration'
import {
  WHITESPACE_COLLAPSE_NEEDED,
  collapseWhitespace,
  collapsedIncludes,
  matchCollapsedAt
} from './collapsed-text-match'

/** Stable preview id across ticks lets the real turn replace it without key churn. */
export const NATIVE_CHAT_STREAMING_ID = 'streaming'

type CachedReplyText = {
  blocks: NativeChatMessage['blocks']
  full: string
  trailing: string
  fullCollapsed: string | null
  trailingCollapsed: string | null
}

const replyTextCache = new WeakMap<NativeChatMessage, CachedReplyText>()

function extractReplyText(blocks: readonly NativeChatBlock[]): { full: string; trailing: string } {
  if (blocks.length === 0) {
    return { full: '', trailing: '' }
  }
  if (blocks.length === 1) {
    const only = blocks[0]
    const text = only?.type === 'text' && typeof only.text === 'string' ? only.text.trim() : ''
    return { full: text, trailing: text }
  }
  const fullParts: string[] = []
  let trailingCount = 0
  let sawNonText = false
  for (let index = blocks.length - 1; index >= 0; index -= 1) {
    const block = blocks[index]
    if (!block) {
      continue
    }
    if (block.type === 'text') {
      if (typeof block.text === 'string') {
        fullParts.push(block.text)
        if (!sawNonText) {
          trailingCount += 1
        }
      }
    } else {
      sawNonText = true
    }
  }
  if (fullParts.length === 0) {
    return { full: '', trailing: '' }
  }
  fullParts.reverse()
  const full = fullParts.join('').trim()
  if (!sawNonText) {
    return { full, trailing: full }
  }
  const trailing =
    trailingCount === 0
      ? ''
      : fullParts
          .slice(fullParts.length - trailingCount)
          .join('')
          .trim()
  return { full, trailing }
}

// Cache reply text per message so preview ticks and renders normalize each row at most once.
function cachedReplyText(message: NativeChatMessage): CachedReplyText {
  const cached = replyTextCache.get(message)
  if (cached && cached.blocks === message.blocks) {
    return cached
  }
  // Status previews quote replies, never the narration after them.
  const { full, trailing } = extractReplyText(withoutNativeChatNarration(message.blocks))
  const entry: CachedReplyText = {
    blocks: message.blocks,
    full,
    trailing,
    fullCollapsed: null,
    trailingCollapsed: null
  }
  replyTextCache.set(message, entry)
  return entry
}

function collapsedFull(entry: CachedReplyText): string {
  if (entry.fullCollapsed === null) {
    entry.fullCollapsed = collapseWhitespace(entry.full)
    if (entry.trailing === entry.full) {
      entry.trailingCollapsed = entry.fullCollapsed
    }
  }
  return entry.fullCollapsed
}

function collapsedTrailing(entry: CachedReplyText): string {
  if (entry.trailingCollapsed === null) {
    entry.trailingCollapsed =
      entry.trailing === entry.full ? collapsedFull(entry) : collapseWhitespace(entry.trailing)
  }
  return entry.trailingCollapsed
}

// Match status-normalized or single-line previews; only extend an active trailing reply, never one closed by tools or thoughts.
function replyCoversPreview(
  entry: CachedReplyText,
  preview: string,
  allowExtendingPrefix: boolean
): boolean {
  if (entry.full.includes(preview)) {
    return true
  }
  const trailing = allowExtendingPrefix ? entry.trailing : ''
  if (trailing && preview.startsWith(trailing)) {
    return true
  }
  const fullNormalized = collapsedFull(entry)
  const previewNeedsCollapse = WHITESPACE_COLLAPSE_NEEDED.test(preview)
  if (trailing) {
    const trailingNormalized = collapsedTrailing(entry)
    if (
      (previewNeedsCollapse || trailingNormalized !== trailing) &&
      matchCollapsedAt(preview, trailingNormalized, 0, 'extend')
    ) {
      return true
    }
  }
  if (!previewNeedsCollapse && fullNormalized === entry.full) {
    return false
  }
  return collapsedIncludes(fullNormalized, preview)
}

// Read past tool/thought rows for the latest assistant words, stopping at the next user-message boundary.
function hasArrivedReply(messages: readonly NativeChatMessage[], preview: string): boolean {
  let isLatestNonQueued = true
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (!message || message.queued || message.pendingSend === 'queued') {
      continue
    }
    if (message.role === 'user') {
      return false
    }
    if (message.role === 'assistant') {
      const entry = cachedReplyText(message)
      if (entry.full) {
        return replyCoversPreview(entry, preview, isLatestNonQueued)
      }
    }
    isLatestNonQueued = false
  }
  return false
}

// Show only working previews ahead of transcript text; always suppress tool stdout/errors because transcript catch-up cannot retire them.
export function deriveNativeChatStreamingText(args: {
  messages: readonly NativeChatMessage[]
  previewText: string | null | undefined
  working: boolean
  previewIsToolOutput?: boolean
}): string | null {
  const { previewText, working, previewIsToolOutput } = args
  if (!working || previewIsToolOutput) {
    return null
  }
  const text = previewText?.trim()
  if (!text) {
    return null
  }
  // Tool/thought rows may follow a sentence; hide only that reply arriving, never a new shorter one.
  if (hasArrivedReply(args.messages, text)) {
    return null
  }
  return text
}

export function nativeChatStreamingMessage(text: string): NativeChatMessage {
  return {
    id: NATIVE_CHAT_STREAMING_ID,
    role: 'assistant',
    blocks: [{ type: 'text', text }],
    timestamp: null,
    source: 'hook'
  }
}
