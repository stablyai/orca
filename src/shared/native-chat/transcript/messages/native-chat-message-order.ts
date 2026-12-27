import type { NativeChatMessage } from '../../native-chat-types'
import { NATIVE_CHAT_STREAMING_ID } from '../streaming/native-chat-streaming'
import {
  isLaunchPromptMessageId,
  isPendingMessageId
} from '../pending-sends/native-chat-pending-sends'
import {
  compareNativeChatTranscriptMessages,
  orderNativeChatTranscriptEntries
} from '../native-chat-transcript-projection'

// Clocks cannot order a null-timestamp preview against a client send or a remote transcript.
export function nativeChatDisplaySortRank(message: NativeChatMessage): number {
  if (message.queued || message.pendingSend === 'queued') {
    return 3
  }
  if (message.id === NATIVE_CHAT_STREAMING_ID) {
    return 2
  }
  if (
    message.pendingSend ||
    isPendingMessageId(message.id) ||
    isLaunchPromptMessageId(message.id)
  ) {
    return 1
  }
  return 0
}

export function compareNativeChatDisplayMessages(
  a: NativeChatMessage,
  b: NativeChatMessage
): number {
  const rank = nativeChatDisplaySortRank(a)
  const difference = rank - nativeChatDisplaySortRank(b)
  return difference || (rank === 0 ? compareNativeChatTranscriptMessages(a, b) : 0)
}

export function orderNativeChatDisplayEntries<T>(
  entries: readonly T[],
  messageOf: (entry: T) => NativeChatMessage
): T[] {
  const tiers: T[][] = [[], [], [], []]
  entries.forEach((entry) => {
    tiers[nativeChatDisplaySortRank(messageOf(entry))]!.push(entry)
  })
  const transcript = tiers[0]!
  const ordered =
    transcript.length > 1 ? orderNativeChatTranscriptEntries(transcript, messageOf) : transcript
  return ordered.concat(tiers[1]!, tiers[2]!, tiers[3]!)
}

export function orderNativeChatDisplayMessages(
  messages: readonly NativeChatMessage[]
): NativeChatMessage[] {
  return orderNativeChatDisplayEntries(messages, (message) => message)
}
