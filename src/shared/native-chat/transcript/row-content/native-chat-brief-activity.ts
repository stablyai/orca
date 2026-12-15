import { BOT_CONTEXT_NOTE_PRESENTATION } from '../../../bots/bot-context-note'
import { nativeChatToolCategory } from '../../tools/native-chat-tool-icon'
import { nativeChatAskRunBlocks } from '../../input/questions/native-chat-ask-row'
import { isNativeChatOrcaCard } from '../../native-chat-orca-card'
import type { NativeChatMessage } from '../../native-chat-types'
import { isNativeChatRowInLiveWorkingTurn } from '../turns/native-chat-live-turn-membership'

/** A view of live work only. The unfiltered journal supplies history and the settled answer. */
export function briefNativeChatMessage(message: NativeChatMessage): NativeChatMessage | null {
  if (
    (message.role === 'user' && !message.unpairedToolResults) ||
    isNativeChatOrcaCard(message) ||
    message.from
  ) {
    return message
  }
  if (message.role === 'reasoning') {
    return null
  }
  const { asks, work } = nativeChatAskRunBlocks(message.blocks)
  const otherWork = asks.length ? new Set(work) : null
  const blocks = message.blocks.filter((block) => {
    if (block.type === 'tool-call' || block.type === 'tool-result') {
      // The ask helper removes both the question and its paired result from work.
      return otherWork !== null && !otherWork.has(block)
    }
    if (block.type !== 'text') {
      return true
    }
    if (block.failure || block.tone === 'error') {
      return true
    }
    if (
      block.botContext ||
      block.presentation === BOT_CONTEXT_NOTE_PRESENTATION ||
      block.providerFrame
    ) {
      return false
    }
    return message.role === 'system' || !!block.presentation || asks.length > 0
  })
  return blocks.length === 0
    ? null
    : blocks.length === message.blocks.length
      ? message
      : { ...message, blocks }
}

// Use only a complete sentence the agent addressed to the reader. Never summarize tool payloads or reasoning text.
function spokenUpdate(message: NativeChatMessage): string | undefined {
  if (message.role !== 'assistant' || isNativeChatOrcaCard(message)) {
    return undefined
  }
  const block = message.blocks.find(
    (entry) => entry.type === 'text' && !entry.presentation && !entry.providerFrame
  )
  if (block?.type !== 'text' || block.failure || block.tone === 'error') {
    return undefined
  }
  const first = block.text.trim().split(/\n|(?<=[.!?])\s|(?<=[。！？])/u, 1)[0]
  if (
    !first ||
    first.length > 120 ||
    !/^[\p{Lu}\p{Lt}\p{Lo}]/u.test(first) ||
    !/[.!…。！।]$/u.test(first) ||
    /[`{}<>$|=[\]/\\]|https?:|::|--\w/u.test(first) ||
    (first.split(/\s+/).length < 3 && !/\p{Lo}{3}/u.test(first))
  ) {
    return undefined
  }
  return first
}

function stageOf(message: NativeChatMessage): string | undefined {
  if (message.role === 'reasoning') {
    return 'Thinking through the request'
  }
  if (message.role !== 'assistant' && message.role !== 'tool') {
    return undefined
  }
  const block = message.blocks.at(-1)
  if (block?.type === 'tool-result') {
    return 'Reviewing tool results'
  }
  if (block?.type === 'text' && !block.presentation && !block.providerFrame) {
    return 'Drafting a response'
  }
  if (block?.type !== 'tool-call') {
    return undefined
  }
  switch (nativeChatToolCategory(block.name, block.mcpIdentity, block.input)) {
    case 'read':
    case 'listFiles':
      return 'Reading files'
    case 'search':
      return 'Searching files'
    case 'webSearch':
    case 'browser':
      return 'Searching the web'
    case 'fileChange':
      return 'Editing files'
    case 'todoList':
      return 'Updating the plan'
    case 'subAgentActivity':
      return 'Coordinating with another agent'
    case null:
    case 'unknown':
    case 'other':
    case 'mcpToolCall':
      return 'Using an external tool'
  }
}

type TranscriptRows = {
  messages: readonly NativeChatMessage[]
  turnKeys: readonly (string | undefined)[]
}

/** Preserve row/turn alignment when requests are queued behind the active turn. */
export function briefNativeChatRows(
  rows: TranscriptRows,
  liveTurnKey: string | undefined,
  unresolved: ReadonlySet<string> | undefined,
  receipts?: { has(id: string): boolean } | null
): TranscriptRows & { activity?: string; update?: string } {
  let update: string | undefined
  let activity: string | undefined
  const messages: NativeChatMessage[] = []
  const turnKeys: (string | undefined)[] = []
  for (const [index, message] of rows.messages.entries()) {
    const key = rows.turnKeys[index]
    const live = isNativeChatRowInLiveWorkingTurn(
      key,
      liveTurnKey,
      true,
      unresolved?.has(message.id)
    )
    if (live) {
      const stage = stageOf(message)
      const spoken = spokenUpdate(message)
      if (stage || spoken) {
        activity = stage
        update = spoken ?? (stage === 'Using an external tool' ? update : undefined)
      }
    }
    const shown = live && !receipts?.has(message.id) ? briefNativeChatMessage(message) : message
    if (shown) {
      messages.push(shown)
      turnKeys.push(key)
    }
  }
  return { messages, turnKeys, activity, update }
}

/** Provider activity can contain shell input or tool output. Only translate known stages here. */
export function briefNativeChatActivity(
  activity: string | null | undefined,
  t: (key: string, fallback: string) => string
): string | null {
  switch (activity ?? '') {
    case 'Running a command':
    case 'Using an external tool':
      return t('chat.briefActivity.step', 'Working on a step…')
    case 'Reading files':
      return t('chat.briefActivity.read', 'Reading files…')
    case 'Searching files':
      return t('chat.briefActivity.find', 'Searching files…')
    case 'Reviewing tool results':
    case 'Reviewing changes':
      return t('chat.briefActivity.review', 'Reviewing the results…')
    case 'Updating the plan':
      return t('chat.briefActivity.plan', 'Updating the plan…')
    case 'Drafting a response':
      return t('chat.briefActivity.reply', 'Preparing a reply…')
    case 'Searching the web':
      return t('chat.briefActivity.search', 'Searching the web…')
    case 'Editing files':
      return t('chat.briefActivity.edit', 'Editing files…')
    case 'Coordinating with another agent':
      return t('chat.briefActivity.coordinate', 'Checking with another agent…')
    case 'Thinking through the request':
      return t('chat.briefActivity.think', 'Thinking it through…')
    default:
      return null
  }
}
