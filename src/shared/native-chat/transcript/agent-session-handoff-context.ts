import type {
  NativeChatMessage,
  NativeChatToolCallBlock,
  NativeChatToolResultBlock
} from '../native-chat-types'
import { isNativeChatOrcaCard } from '../native-chat-orca-card'
import { isDeliveredNativeChatUserMessage } from '../input/questions/native-chat-ask-answer'
import { isWordlessProviderFrameBlock } from './notices/native-chat-provider-frame-summary'
import { pairToolBlocks, type NativeChatToolPair } from '../tools/native-chat-tool-pairs'
import { formatToolInputPreview } from '../tools/native-chat-tool-summary'
import { sliceAtCodeUnitLimit } from '../../text/surrogate-safe-text-slice'
import { MAX_CONTEXT_CHARS } from '../../agent-session/requests/agent-session-context-budget'
import { agentJournalToolCallLifecycle } from '../../agent-session/journal/agent-journal-tool-call-lifecycle'
import { withoutNativeChatVisualDirectiveLines } from '../visuals/native-chat-visual-directive'
import { workerTranscriptBlockFallbacks } from './worker-transcript-text'
import { isInlineDataUrl } from '../attachments/native-chat-inline-data-url'

const MAX_TOOL_CHARS = 8_000
const MAX_MESSAGE_CHARS = 8_000
const MAX_TOOL_INPUT_CHARS = 1_000
const MAX_TOOL_OUTPUT_CHARS = 2_000
const MIN_ENTRY_CHARS = 256
const OMISSION_MARKER = '[Orca: some saved chat messages or tool details omitted from this excerpt]'
const SWITCH_NOTICE_CHARS = 192
const SPEAKER_LABEL =
  /^\[(?:user(?: queued| unsent)?|assistant|system|reasoning|other input|tool(?: result(?: error)?)?)\](?!\()/
const SHORTENING_MARKER = '\n[Orca: middle omitted]\n'
const INLINE_SHORTENING_MARKER = SHORTENING_MARKER.replaceAll('\n', ' ')

type ToolEvidencePart = { block: NativeChatToolCallBlock | NativeChatToolResultBlock; text: string }
type ContextEntry = { messageIndex: number; blockIndex: number; text: string }
type ConversationMessage = {
  messageIndex: number
  message: NativeChatMessage
  entries: ContextEntry[]
}

/** Budget conversation messages separately from tool evidence, then restore transcript order. */
export function buildAgentSessionHandoffContext(
  messages: readonly NativeChatMessage[],
  reservedChars = 0,
  providerSwitch?: { journalTruncated: boolean }
): string {
  const switching = providerSwitch !== undefined
  const { candidates, prompts } = prioritizeConversation(messages, providerSwitch)
  const tools = selectToolEvidence(messages, prompts)
  const entries: ContextEntry[] = [...tools.entries]
  let remaining =
    MAX_CONTEXT_CHARS -
    Math.max(0, reservedChars) -
    contextEntryChars(entries) -
    (providerSwitch ? SWITCH_NOTICE_CHARS : OMISSION_MARKER.length) -
    2
  let omitted = candidates.length
  let shortened = 0
  for (const candidate of candidates) {
    if (remaining < MIN_ENTRY_CHARS) {
      break
    }
    const limit = Math.min(MAX_MESSAGE_CHARS, remaining) - 2
    const selected = excerptConversation(candidate.entries, limit, switching)
    entries.push(...selected.entries)
    remaining -= contextEntryChars(selected.entries)
    omitted--
    shortened += Number(selected.shortened)
  }

  entries.sort(
    (left, right) => left.messageIndex - right.messageIndex || left.blockIndex - right.blockIndex
  )
  if (!entries.length) {
    return ''
  }
  const notices = []
  if (providerSwitch?.journalTruncated) {
    notices.push('The saved history was sampled or clipped before formatting.')
  }
  if (omitted || shortened || tools.omitted) {
    notices.push(
      `Of the rows read, ${omitted} messages were omitted, ${shortened} shortened and ${tools.omitted} tool exchanges omitted or shortened.`
    )
  }
  return [
    ...(notices.length ? [providerSwitch ? `[Orca: ${notices.join(' ')}]` : OMISSION_MARKER] : []),
    ...entries.map((entry) => entry.text)
  ].join('\n\n')
}

function contextEntryChars(entries: readonly { text: string }[]): number {
  return entries.reduce((chars, entry) => chars + entry.text.length + 2, 0)
}

function prioritizeConversation(
  messages: readonly NativeChatMessage[],
  providerSwitch?: { journalTruncated: boolean }
) {
  const switching = providerSwitch !== undefined
  const prompts = switching ? new Set<number>() : undefined
  const candidates = messages.flatMap((message, messageIndex) => {
    if (isNativeChatOrcaCard(message) || message.role === 'reasoning') {
      return []
    }
    const fallbacks = workerTranscriptBlockFallbacks(message.blocks)
    const entries = message.blocks.flatMap((block, blockIndex) => {
      let text = fallbacks.get(blockIndex) ?? ''
      if (block.type === 'text' && !isWordlessProviderFrameBlock(block)) {
        text =
          message.role === 'user' ? block.text : withoutNativeChatVisualDirectiveLines(block.text)
      } else if (block.type === 'image-ref') {
        const label =
          block.path ??
          (block.url && !isInlineDataUrl(block.url) ? block.url : null) ??
          block.alt ??
          'image omitted'
        text = `[image] ${excerpt(previewSource(label, switching), MAX_MESSAGE_CHARS / 2, switching)}`
      }
      // A journal excerpt may already have put an inline label after its own cut.
      if (providerSwitch?.journalTruncated) {
        text = text.replace(/\n…\n(?=\[)/g, (cut, offset: number) =>
          SPEAKER_LABEL.test(text.slice(offset + cut.length)) ? '\n… ' : cut
        )
      }
      return text.trim() ? [{ messageIndex, blockIndex, text }] : []
    })
    if (!entries.length) {
      return []
    }
    if (
      prompts &&
      isDeliveredNativeChatUserMessage(message) &&
      !message.from &&
      !message.automationRun &&
      !message.restartContinuation &&
      !message.command &&
      message.sentAs !== 'goal'
    ) {
      prompts.add(messageIndex)
    }
    if (switching && entries.length > 1) {
      for (const entry of entries.slice(1)) {
        entry.text = entry.text.replace(SPEAKER_LABEL, '\\$&')
      }
    }
    const delivery = message.queued ? ' queued' : message.unsent ? ' unsent' : ''
    const role =
      prompts && message.role === 'user' && !prompts.has(messageIndex) && !delivery
        ? 'other input'
        : message.role
    entries[0].text = `[${role}${delivery}] ${entries[0].text}`
    return [{ messageIndex, message, entries }]
  })
  const delivered = candidates.filter(({ message }) => !message.queued && !message.unsent)
  const isUser = ({ message, messageIndex }: ConversationMessage) =>
    prompts?.size ? prompts.has(messageIndex) : message.role === 'user'
  const firstUser = delivered.find(isUser)
  const latestUser = delivered.findLast(isUser)
  const latestAssistant = delivered.findLast(({ message }) => message.role === 'assistant')
  const proposals = new Set<ConversationMessage>()
  if (prompts) {
    delivered.forEach((candidate, index) => {
      const previous = delivered[index - 1]
      if (prompts.has(candidate.messageIndex) && previous?.message.role === 'assistant') {
        proposals.add(previous)
      }
    })
  }
  const priority = (candidate: ConversationMessage): number => {
    // The original request frames everything after it, so it is kept beside the latest exchange.
    if (candidate === latestUser || candidate === latestAssistant || candidate === firstUser) {
      return 0
    }
    if (prompts?.has(candidate.messageIndex)) {
      return 1
    }
    if (proposals.has(candidate)) {
      return 2
    }
    return candidate.message.queued || candidate.message.unsent ? 4 : 3
  }
  candidates.sort(
    (left, right) => priority(left) - priority(right) || right.messageIndex - left.messageIndex
  )
  return { candidates, prompts }
}

function selectToolEvidence(
  messages: readonly NativeChatMessage[],
  prompts?: ReadonlySet<number>
): {
  entries: ContextEntry[]
  omitted: number
} {
  const blocks: (NativeChatToolCallBlock | NativeChatToolResultBlock)[] = []
  const positions = new Map<
    NativeChatToolCallBlock | NativeChatToolResultBlock,
    { messageIndex: number; blockIndex: number }
  >()
  const pairsByMessage: { pair: NativeChatToolPair; blockIndex: number }[][] = messages.map(
    () => []
  )
  messages.forEach((message, messageIndex) => {
    if (isNativeChatOrcaCard(message) || message.role === 'reasoning') {
      return
    }
    message.blocks.forEach((block, blockIndex) => {
      if (block.type === 'tool-call' || block.type === 'tool-result') {
        blocks.push(block)
        positions.set(block, { messageIndex, blockIndex })
      }
    })
  })
  for (const pair of pairToolBlocks(blocks)) {
    const block = pair.result ?? pair.call
    const position = block && positions.get(block)
    if (position) {
      // Prioritize a cross-message pair with its later result, keeping its call context together.
      pairsByMessage[position.messageIndex].push({ pair, blockIndex: position.blockIndex })
    }
  }
  // Keep the last result before each user reply ahead of repeated calls within a turn.
  const results: NativeChatToolPair[] = []
  const rest: NativeChatToolPair[] = []
  let wantResult = Boolean(prompts?.size)
  for (let messageIndex = messages.length - 1; messageIndex >= 0; messageIndex--) {
    const pairs = pairsByMessage[messageIndex]
    pairs.sort((left, right) => left.blockIndex - right.blockIndex)
    for (let index = pairs.length - 1; index >= 0; index--) {
      const { pair } = pairs[index]
      if (wantResult && pair.result) {
        results.push(pair)
        wantResult = false
      } else {
        rest.push(pair)
      }
    }
    wantResult ||= prompts?.has(messageIndex) === true
  }
  const entries: ContextEntry[] = []
  let remaining = MAX_TOOL_CHARS
  let omitted = results.length + rest.length
  for (const [index, pair] of [...results, ...rest].entries()) {
    if (remaining < MIN_ENTRY_CHARS) {
      break
    }
    const share = Math.floor(remaining / Math.max(1, results.length - index))
    const formatted = formatToolPair(
      pair,
      Math.min(remaining, Math.max(512, share)),
      prompts !== undefined
    )
    omitted -= Number(!formatted.shortened)
    for (const { block, text } of formatted.parts) {
      const position = positions.get(block)
      if (position) {
        entries.push({ ...position, text })
      }
    }
    remaining -= contextEntryChars(formatted.parts)
  }
  return { entries, omitted }
}

function excerptConversation(
  entries: readonly ContextEntry[],
  maxChars: number,
  switching: boolean
): { entries: readonly ContextEntry[]; shortened: boolean } {
  const text = entries.map((entry) => entry.text).join('\n\n')
  if (text.length <= maxChars) {
    return { entries, shortened: false }
  }
  // Keep block positions so tool evidence stays between the surrounding prose.
  const { headEnd, tailStart } = excerptBounds(text, maxChars - 2)
  const head = sliceConversation(entries, 0, headEnd)
  const tail = sliceConversation(entries, tailStart, text.length)
  const lastHead = head.at(-1)
  if (switching && tail[0]?.text.startsWith('[')) {
    tail[0].text = INLINE_SHORTENING_MARKER + tail[0].text
  } else if (lastHead) {
    lastHead.text += SHORTENING_MARKER
  }
  return { entries: [...head, ...tail], shortened: true }
}

function sliceConversation(
  entries: readonly ContextEntry[],
  start: number,
  end: number
): ContextEntry[] {
  let offset = 0
  return entries.flatMap((entry) => {
    const text = entry.text.slice(Math.max(0, start - offset), Math.max(0, end - offset))
    offset += entry.text.length + 2
    return text ? [{ ...entry, text }] : []
  })
}

function previewSource(value: string, switching: boolean): string {
  return switching ? value.replace(/(?:\r\n?|\n|\u2028|\u2029)(?=\[)/g, '\\n') : value
}

function formatToolPair(
  pair: NativeChatToolPair,
  maxChars: number,
  switching: boolean
): { parts: ToolEvidencePart[]; shortened: boolean } {
  const parts: ToolEvidencePart[] = []
  let shortened = false
  // Neither an original newline nor a cut before a role label may start a speaker row.
  const preview = (value: string, limit: number): string => {
    const source = previewSource(value, switching)
    const text = excerpt(source, limit, switching)
    shortened ||= text !== source
    return text
  }
  const reference = (id: string | undefined) =>
    id ? `call=${switching ? preview(id, 100) : excerpt(id, 100)} ` : ''
  if (pair.call) {
    const call = pair.call
    const state = agentJournalToolCallLifecycle(call)
    parts.push({
      block: call,
      text: `[tool ${preview(call.name, 100)}${state ? ` ${state}` : ''} input preview] ${reference(call.callId)}`
    })
  }
  if (pair.result) {
    parts.push({
      block: pair.result,
      text: `[tool result${pair.result.isError ? ' error' : ''}] ${reference(pair.result.callId)}`
    })
  }
  let remaining = maxChars - contextEntryChars(parts)
  if (remaining < 0) {
    return { parts: [], shortened: true }
  }
  for (const part of parts) {
    const input = part.block.type === 'tool-call'
    const value =
      part.block.type === 'tool-call' ? formatToolInputPreview(part.block.input) : part.block.output
    const limit = input
      ? Math.min(MAX_TOOL_INPUT_CHARS, pair.result ? Math.floor(remaining / 2) : remaining)
      : Math.min(MAX_TOOL_OUTPUT_CHARS, remaining)
    const text = preview(value, limit)
    part.text += text
    remaining -= text.length
  }
  return { parts, shortened }
}

function excerpt(value: string, maxChars: number, inlineMarker = false): string {
  if (value.length <= maxChars) {
    return value
  }
  if (maxChars < SHORTENING_MARKER.length) {
    return sliceAtCodeUnitLimit(value, maxChars)
  }
  const { headEnd, tailStart } = excerptBounds(value, maxChars)
  const marker = inlineMarker ? INLINE_SHORTENING_MARKER : SHORTENING_MARKER
  return value.slice(0, headEnd) + marker + value.slice(tailStart)
}

function excerptBounds(value: string, maxChars: number): { headEnd: number; tailStart: number } {
  const available = Math.max(0, maxChars - SHORTENING_MARKER.length)
  const headEnd = sliceAtCodeUnitLimit(value, Math.ceil(available / 2)).length
  let tailStart = value.length - Math.floor(available / 2)
  const code = value.charCodeAt(tailStart)
  if (code >= 0xdc00 && code <= 0xdfff) {
    tailStart++
  }
  return { headEnd, tailStart }
}
