import { pairToolBlocks } from '../../tools/native-chat-tool-pairs'
import type {
  NativeChatBlock,
  NativeChatMessage,
  NativeChatTextBlock
} from '../../native-chat-types'

export const PI_REASONING_PRESENTATION = 'pi-thinking'
const PI_KEY_PREFIX = 'legacy:pi:'
const PART = ':pi-part:'
const parts = new WeakMap<NativeChatMessage, NativeChatMessage[]>()

// Journal key components escape colons, so this suffix only occurs on display rows.
export function importedPiSourceId(id: string): string {
  const offset = id.startsWith(PI_KEY_PREFIX) ? id.lastIndexOf(PART) : -1
  return offset < PI_KEY_PREFIX.length ? id : id.slice(0, offset)
}

export function isImportedPiThinking(
  block: NativeChatBlock
): block is NativeChatTextBlock & { presentation: typeof PI_REASONING_PRESENTATION } {
  return block.type === 'text' && block.presentation === PI_REASONING_PRESENTATION
}

export function isImportedPiReply(message: NativeChatMessage): boolean {
  return (
    message.role === 'assistant' &&
    message.id.startsWith(PI_KEY_PREFIX) &&
    message.blocks.some(isImportedPiThinking)
  )
}

// Move a folded result beside its own call when notes intervene.
function pairedTools(blocks: NativeChatBlock[]) {
  if (!blocks.some((block) => block.type === 'tool-result')) {
    return null
  }
  const pairs = new Map<NativeChatBlock, NativeChatBlock>()
  for (const { call, result } of pairToolBlocks(blocks)) {
    if (call && result) {
      pairs.set(call, result)
      pairs.set(result, call)
    }
  }
  return pairs
}

// One Pi entry has one journal cursor even when notes alternate with answers.
function importedPiReplyRows(message: NativeChatMessage): NativeChatMessage[] {
  const cached = parts.get(message)
  if (cached) {
    return cached
  }
  const pairs = pairedTools(message.blocks)
  const rows: NativeChatMessage[] = []
  let answer: NativeChatMessage | undefined
  for (const block of message.blocks) {
    const paired = pairs?.get(block)
    if (paired && block.type === 'tool-result') {
      continue
    }
    const role = isImportedPiThinking(block) ? 'reasoning' : 'assistant'
    let row = rows.at(-1)
    if (row?.role !== role) {
      row = {
        ...message,
        id: message.id + PART + rows.length,
        role,
        blocks: [],
        ...(role === 'reasoning' ? { state: 'completed' } : {})
      }
      rows.push(row)
    }
    row.blocks.push(block)
    if (paired) {
      row.blocks.push(paired)
    }
    if (role === 'assistant' && (block.type === 'text' || block.type === 'image-ref')) {
      answer = row
    }
  }
  // Fork and other response actions need the original item ID, even with trailing notes or tools.
  const original = answer ?? rows.findLast((row) => row.role === 'assistant') ?? rows.at(-1)!
  original.id = message.id
  parts.set(message, rows)
  return rows
}

export function splitImportedPiReplies(messages: NativeChatMessage[]): NativeChatMessage[] {
  let output: NativeChatMessage[] | undefined
  for (let index = 0; index < messages.length; index++) {
    const message = messages[index]!
    if (!isImportedPiReply(message)) {
      output?.push(message)
      continue
    }
    output ??= messages.slice(0, index)
    for (const row of importedPiReplyRows(message)) {
      output.push(row)
    }
  }
  return output ?? messages
}
