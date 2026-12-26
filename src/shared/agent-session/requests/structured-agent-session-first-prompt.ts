import type { AgentJournalRenderItem } from '../journal/agent-session-journal-types'
import { isRootAgentJournalItem } from '../journal/agent-session-journal-producer'
import { connectorMessageShownBlocks } from '../../connector-asker-prompt'
import { antigravityUserDisplayText } from '../view/messages/antigravity-orca-context-prefix'
import { claudeSavedPromptBlocks } from '../view/messages/claude-saved-prompt'
import { isStructuredAgentSessionCommandEntry } from './structured-agent-session-command-entry'
import { orcaDispatchTaskBodyOffset } from '../../orchestration/workers/orca-dispatch-status-prompt'
import { sliceAtCodeUnitLimit } from '../../text/surrogate-safe-text-slice'
import { splitBotMentions } from '../../bots/turns/bot-mention-context'
import { stripSentImagePromptMarkers } from '../../native-chat/transcript/images/native-chat-sent-image-prompt-markers'

export const STRUCTURED_CHAT_NAME_PROMPT_LIMIT = 4000
/** Joined regenerate context: first-prompt head plus later-turn tail. */
export const STRUCTURED_CHAT_REGENERATE_NAME_PROMPT_LIMIT = 12000

export function hasStructuredChatPromptText(prompt: string): boolean {
  return /[\p{L}\p{N}]/u.test(prompt)
}

export function firstStructuredAgentSessionPrompt(
  items: readonly AgentJournalRenderItem[]
): string {
  for (const item of items) {
    const prompt = structuredAgentSessionPromptFromItem(item)
    if (prompt) {
      return prompt
    }
  }
  return ''
}

export function structuredAgentSessionUserPrompts(
  items: readonly AgentJournalRenderItem[],
  limit = STRUCTURED_CHAT_REGENERATE_NAME_PROMPT_LIMIT
): string[] {
  const prompts: string[] = []
  for (const item of items) {
    const prompt = structuredAgentSessionPromptFromItem(item, limit, true)
    if (prompt) {
      prompts.push(prompt)
    }
  }
  return prompts
}

const NAMING_PROMPT_SEPARATOR = '\n…\n'
/** Slack for the `N. ` prefix while a long chat is still being paged. */
const NAMING_PROMPT_NUMBER_SLACK = 8

/** Numbered user turns for a person-asked rename; a single turn stays unnumbered. */
export function joinStructuredChatNamingPrompts(prompts: readonly string[]): string {
  if (prompts.length === 0) {
    return ''
  }
  if (prompts.length === 1) {
    return prompts[0] ?? ''
  }
  const joined = prompts.map((prompt, index) => `${index + 1}. ${prompt}`).join('\n')
  if (joined.length <= STRUCTURED_CHAT_REGENERATE_NAME_PROMPT_LIMIT) {
    return joined
  }
  const head = sliceAtCodeUnitLimit(joined, STRUCTURED_CHAT_NAME_PROMPT_LIMIT)
  const tailBudget =
    STRUCTURED_CHAT_REGENERATE_NAME_PROMPT_LIMIT - head.length - NAMING_PROMPT_SEPARATOR.length
  const tailStart = joined.length - Math.max(0, tailBudget)
  return `${head}${NAMING_PROMPT_SEPARATOR}${sliceFromCodeUnit(joined, tailStart)}`
}

/** Keeps the opening turns and a rolling tail so a long chat still names its latest messages. */
export function createStructuredChatNamingPromptWindow(): {
  add: (prompt: string) => void
  prompts: () => string[]
} {
  const head: string[] = []
  const tail: string[] = []
  let headJoinedLength = 0
  let headUnits = 0
  let tailUnits = 0
  let overflow = false
  const cost = (prompt: string) => prompt.length + NAMING_PROMPT_NUMBER_SLACK
  const nextJoinedLength = (prompt: string) => {
    if (head.length === 0) {
      return prompt.length
    }
    const firstTurnNumberPrefix = head.length === 1 ? 3 : 0
    const nextNumberPrefix = String(head.length + 1).length + 2
    return headJoinedLength + firstTurnNumberPrefix + 1 + nextNumberPrefix + prompt.length
  }
  const trimTail = () => {
    const budget =
      STRUCTURED_CHAT_REGENERATE_NAME_PROMPT_LIMIT - headUnits - NAMING_PROMPT_SEPARATOR.length
    let lastRemoved: string | undefined
    while (tail.length > 1 && tailUnits > budget) {
      const removed = tail.shift()
      if (removed) {
        tailUnits -= cost(removed)
        lastRemoved = removed
      }
    }
    if (lastRemoved) {
      const remaining = budget - tailUnits - NAMING_PROMPT_NUMBER_SLACK - 1
      if (remaining > 0) {
        const body = lastRemoved.startsWith('…') ? lastRemoved.slice(1) : lastRemoved
        const suffix = `…${sliceFromCodeUnit(body, Math.max(0, body.length - remaining))}`
        if (suffix.length > 1) {
          tail.unshift(suffix)
          tailUnits += cost(suffix)
        }
      }
    }
  }
  return {
    add(prompt: string) {
      const units = cost(prompt)
      const joinedLength = nextJoinedLength(prompt)
      if (!overflow && joinedLength <= STRUCTURED_CHAT_REGENERATE_NAME_PROMPT_LIMIT) {
        head.push(prompt)
        headJoinedLength = joinedLength
        headUnits += units
        return
      }
      if (!overflow) {
        overflow = true
        while (head.length > 1 && headUnits > STRUCTURED_CHAT_NAME_PROMPT_LIMIT) {
          const moved = head.pop()
          if (!moved) {
            break
          }
          const movedUnits = cost(moved)
          headUnits -= movedUnits
          tail.unshift(moved)
          tailUnits += movedUnits
        }
        if (head.length === 1 && headUnits > STRUCTURED_CHAT_NAME_PROMPT_LIMIT) {
          const maxOpeningChars = Math.max(
            1,
            STRUCTURED_CHAT_NAME_PROMPT_LIMIT - NAMING_PROMPT_NUMBER_SLACK
          )
          const opening = head[0]
          const prefix = sliceAtCodeUnitLimit(opening, maxOpeningChars)
          const remainder = opening.slice(prefix.length)
          head[0] = prefix
          headUnits = cost(prefix)
          if (remainder) {
            tail.unshift(remainder)
            tailUnits += cost(remainder)
          }
        }
      }
      tail.push(prompt)
      tailUnits += units
      trimTail()
    },
    prompts: () => head.concat(tail)
  }
}

function structuredAgentSessionPromptFromItem(
  item: AgentJournalRenderItem,
  limit = STRUCTURED_CHAT_NAME_PROMPT_LIMIT,
  preserveTailOnOverflow = false
): string {
  const body = item.body
  if (
    body.kind !== 'message' ||
    body.role !== 'user' ||
    !isRootAgentJournalItem(item) ||
    isStructuredAgentSessionCommandEntry(body) ||
    // Orca's own turns (a bot's kickoff, a card click, a takeover) are not what was asked.
    (body.origin !== undefined && body.origin !== 'connector')
  ) {
    return ''
  }
  let prompt = ''
  const agyUser = antigravityUserDisplayText(item)
  if (agyUser === null) {
    return ''
  }
  const blocks =
    agyUser !== undefined
      ? [{ type: 'text' as const, text: agyUser }]
      : (claudeSavedPromptBlocks(item) ?? connectorMessageShownBlocks(body))
  const isWorkerTask = body.from?.orchestration?.message === 'task'
  const imageCount = blocks.filter((block) => block.type === 'image-ref').length
  for (const block of blocks) {
    if (block.type === 'text') {
      if (prompt) {
        prompt += '\n'
      }
      const rawText = isWorkerTask
        ? block.text.slice(orcaDispatchTaskBodyOffset(block.text) ?? 0)
        : block.text
      // A title names what was asked; `[Image #N]` only says where an image sat.
      const text = splitBotMentions(stripSentImagePromptMarkers(rawText, imageCount))
        .map((part) => (typeof part === 'string' ? part : `@${part.name}`))
        .join('')
      if (preserveTailOnOverflow) {
        prompt += text
      } else {
        prompt += sliceAtCodeUnitLimit(text, limit - prompt.length)
        if (prompt.length >= limit) {
          break
        }
      }
    }
  }
  const trimmed = prompt.trim()
  if (!hasStructuredChatPromptText(trimmed)) {
    return ''
  }
  if (!preserveTailOnOverflow || trimmed.length <= limit) {
    return trimmed
  }
  const head = sliceAtCodeUnitLimit(trimmed, Math.min(STRUCTURED_CHAT_NAME_PROMPT_LIMIT, limit))
  const tailBudget = Math.max(0, limit - head.length - NAMING_PROMPT_SEPARATOR.length)
  return `${head}${NAMING_PROMPT_SEPARATOR}${sliceFromCodeUnit(trimmed, trimmed.length - tailBudget)}`
}

function sliceFromCodeUnit(value: string, start: number): string {
  if (start <= 0) {
    return value
  }
  if (start >= value.length) {
    return ''
  }
  const code = value.charCodeAt(start)
  const index = code >= 0xdc00 && code <= 0xdfff ? start + 1 : start
  return value.slice(index)
}
