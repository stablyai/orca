// Use status previews until transcript replies catch up; share desktop/mobile visibility to avoid duplicate bubbles.

import type { NativeChatMessage } from '../../native-chat-types'

/** Stable preview id across ticks lets the real turn replace it without key churn. */
export const NATIVE_CHAT_STREAMING_ID = 'streaming'

function assistantText(message: NativeChatMessage | undefined): string {
  if (!message || message.role !== 'assistant') {
    return ''
  }
  return message.blocks
    .filter((b) => b.type === 'text')
    .map((b) => (b.type === 'text' ? b.text : ''))
    .join('')
    .trim()
}

function normalizedText(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

const STREAMING_PREVIEW_SCAN_CHARS = 4096

// Preview text is single-line and capped; compare it to transcript text on normalized whitespace.
function sameStreamedText(transcript: string, preview: string): boolean {
  if (!transcript) {
    return false
  }
  if (transcript.includes(preview) || preview.startsWith(transcript)) {
    return true
  }
  const transcriptText = normalizedText(
    transcript.slice(0, Math.min(transcript.length, STREAMING_PREVIEW_SCAN_CHARS))
  )
  const previewText = normalizedText(preview)
  return transcriptText.includes(previewText) || previewText.startsWith(transcriptText)
}

// Read past tool/thought rows for the latest assistant words, stopping at the next user-message boundary.
export function latestNativeChatReplyText(
  messages: readonly NativeChatMessage[],
  after = -1
): string {
  for (let index = messages.length - 1; index > after; index -= 1) {
    const message = messages[index]!
    if (message.queued || message.pendingSend === 'queued') {
      continue
    }
    if (message.role === 'user') {
      return ''
    }
    const text = assistantText(message)
    if (text) {
      return text
    }
  }
  return ''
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
  const messages = args.messages
  const lastMessage = messages.findLast(
    (message) => !message.queued && message.pendingSend !== 'queued'
  )
  if (sameStreamedText(assistantText(lastMessage), text)) {
    return null
  }
  // Tool/thought rows may follow a sentence; still hide only the same streamed reply.
  if (sameStreamedText(latestNativeChatReplyText(messages), text)) {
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
