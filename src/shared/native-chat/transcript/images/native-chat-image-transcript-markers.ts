import { unwrapClaudePastedContent } from '../../../agent-hook-listener/providers/claude/transcripts/claude-pasted-content'
import {
  stripAnsiEscapeSequences,
  TERMINAL_CONTROL_CHARACTER_PATTERN
} from '../../../terminal/protocol/escape/ansi-escape-sequences'
import { isTextBlock, type NativeChatBlock, type NativeChatMessage } from '../../native-chat-types'
import {
  IMAGE_PROMPT_MARKER,
  stripImagePromptMarker
} from './native-chat-sent-image-prompt-markers'

// Keep whitespace and path starts disjoint so incomplete markers cannot rescan their suffix.
const IMAGE_SOURCE_MARKER = /^\[Image:\s*source:\s*(\S.*?|[^\S\r\n\u2028\u2029])\]\s*$/

export function imageSourcePathFromText(text: string): string | null {
  return text.match(IMAGE_SOURCE_MARKER)?.[1]?.trim() ?? null
}

const imageSourcePaths = new WeakMap<NativeChatMessage['blocks'], string[]>()
const normalizedUserTexts = new WeakMap<NativeChatMessage['blocks'], string>()
const imagePromptMarkers = new WeakMap<NativeChatMessage['blocks'], boolean>()

/** Source paths only from all-text turns whose every block is an image-source marker. Claude groups multi-image pastes into one turn;
 * requiring one block misses them, while accepting mixed blocks would hide real prompts. */
export function imageSourcePathsFromMessage(message: NativeChatMessage): string[] {
  if (message.role !== 'user') {
    return []
  }
  const cached = imageSourcePaths.get(message.blocks)
  if (cached) {
    return cached
  }
  const paths = deriveImageSourcePaths(message)
  imageSourcePaths.set(message.blocks, paths)
  return paths
}

function deriveImageSourcePaths(message: NativeChatMessage): string[] {
  const paths: string[] = []
  for (const block of message.blocks) {
    if (!isTextBlock(block)) {
      return []
    }
    const path = imageSourcePathFromText(block.text)
    if (path === null) {
      return []
    }
    paths.push(path)
  }
  return paths
}

export function isImageSourceUserTurn(message: NativeChatMessage): boolean {
  return imageSourcePathsFromMessage(message).length > 0
}

function cleanNativeChatUserText(text: string): string {
  // Strip sequences first so their printable tails cannot survive a lone-control pass.
  return stripImagePromptMarker(
    stripAnsiEscapeSequences(unwrapClaudePastedContent(text)).replace(
      TERMINAL_CONTROL_CHARACTER_PATTERN,
      ''
    )
  )
}

/** Normalizes PTY-backed user text into the pending-echo comparison key. */
export function normalizeNativeChatUserText(text: string): string {
  return cleanNativeChatUserText(text).trim().replace(/\s+/g, ' ')
}

/** Preserves line breaks while normalizing each non-empty line for merged-send boundary matching. */
export function normalizeNativeChatUserLines(text: string): string[] {
  return cleanNativeChatUserText(text)
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/\s+/g, ' '))
    .filter((line) => line.length > 0)
}

export function normalizedNativeChatUserMessageText(message: NativeChatMessage): string | null {
  if (message.role !== 'user') {
    return null
  }
  const cached = normalizedUserTexts.get(message.blocks)
  if (cached !== undefined) {
    return cached || null
  }
  const normalized = normalizeNativeChatUserText(
    message.blocks
      .filter(isTextBlock)
      .map((block) => unwrapClaudePastedContent(block.text))
      .join(' ')
  )
  normalizedUserTexts.set(message.blocks, normalized)
  return normalized || null
}

export function normalizedNativeChatUserMessageLines(message: NativeChatMessage): string[] {
  if (message.role !== 'user') {
    return []
  }
  return normalizeNativeChatUserLines(
    message.blocks
      .filter(isTextBlock)
      .map((block) => unwrapClaudePastedContent(block.text))
      .join(' ')
  )
}

function stripImagePromptMarkersFromTextBlocks(
  blocks: readonly NativeChatBlock[]
): NativeChatBlock[] {
  let sawText = false
  let next: NativeChatBlock[] | null = null
  for (let index = 0; index < blocks.length; index += 1) {
    const block = blocks[index]!
    if (!isTextBlock(block)) {
      next?.push(block)
      continue
    }
    const isFirstText = !sawText
    sawText = true
    const text = stripImagePromptMarker(block.text)
    if (!text.trim() && (text !== block.text || isFirstText)) {
      next ??= blocks.slice(0, index)
      continue
    }
    if (text !== block.text) {
      next ??= blocks.slice(0, index)
      next.push({ ...block, text })
      continue
    }
    next?.push(block)
  }
  return next ?? (blocks as NativeChatBlock[])
}

export function hasImagePromptMarker(message: NativeChatMessage): boolean {
  const cached = imagePromptMarkers.get(message.blocks)
  if (cached !== undefined) {
    return cached
  }
  const hasMarker = message.blocks.some(
    (block) => isTextBlock(block) && IMAGE_PROMPT_MARKER.test(block.text)
  )
  imagePromptMarkers.set(message.blocks, hasMarker)
  return hasMarker
}

function isImagePromptTurn(message: NativeChatMessage | undefined): message is NativeChatMessage {
  return message?.role === 'user' && hasImagePromptMarker(message)
}

/** Consecutive source turns and their prompt form one preparation dependency. Claude writes the
 *  prompt first and its source turns right after; a prompt following its sources is also folded. */
export function nativeChatImageTranscriptUnits(
  messages: readonly NativeChatMessage[]
): NativeChatMessage[][] {
  const units: NativeChatMessage[][] = []
  let index = 0
  while (index < messages.length) {
    const unit = imageTranscriptUnitAt(messages, index)
    units.push(unit)
    index += unit.length
  }
  return units
}

/** Only adjacent user turns can form multi-message image units. */
export function nativeChatImageTranscriptGroups(
  messages: readonly NativeChatMessage[]
): NativeChatMessage[][] {
  const groups: NativeChatMessage[][] = []
  let index = 0
  while (index < messages.length) {
    if (messages[index]!.role !== 'user' || messages[index + 1]?.role !== 'user') {
      index += 1
      continue
    }
    const unit = imageTranscriptUnitAt(messages, index)
    if (unit.length > 1) {
      groups.push(unit)
    }
    index += unit.length
  }
  return groups
}

function imageTranscriptUnitAt(
  messages: readonly NativeChatMessage[],
  index: number
): NativeChatMessage[] {
  const first = messages[index]!
  const members = [first]
  if (first.role !== 'user') {
    return members
  }
  const sourceFirst = isImageSourceUserTurn(first)
  if (sourceFirst || isImagePromptTurn(first)) {
    while (index + 1 < messages.length) {
      const next = messages[index + 1]!
      if (next.source !== first.source || !isImageSourceUserTurn(next)) {
        break
      }
      members.push(next)
      index += 1
    }
    const prompt = messages[index + 1]
    if (sourceFirst && prompt?.source === first.source && isImagePromptTurn(prompt)) {
      members.push(prompt)
    }
  }
  return members
}

/** Claude records image paths as source turns next to a prompt carrying image
 *  markers. Merge the whole run back into one native user turn. */
export function normalizeImageTranscriptMessages(
  messages: readonly NativeChatMessage[]
): NativeChatMessage[] {
  const rows: NativeChatMessage[] = []
  for (const unit of nativeChatImageTranscriptUnits(messages)) {
    const first = unit[0]!
    if (unit.length === 1 && first.role !== 'user') {
      rows.push(first)
    } else {
      for (const row of normalizeImageTranscriptUnit(unit)) {
        rows.push(row)
      }
    }
  }
  return rows.length === messages.length && rows.every((row, index) => row === messages[index])
    ? (messages as NativeChatMessage[])
    : rows
}

/** The unit's one non-source row, wherever Claude wrote it relative to its sources. */
export function imageTranscriptUnitPrompt(
  unit: readonly NativeChatMessage[]
): NativeChatMessage | undefined {
  return unit.find((message) => !isImageSourceUserTurn(message))
}

export function normalizeImageTranscriptUnit(
  messages: readonly NativeChatMessage[]
): NativeChatMessage[] {
  const prompt = imageTranscriptUnitPrompt(messages)
  const sources = messages.filter((message) => message !== prompt)
  if (sources.length > 0) {
    const images = (source: NativeChatMessage) =>
      imageSourcePathsFromMessage(source).map((path) => ({ type: 'image-ref' as const, path }))
    return prompt
      ? [
          {
            ...prompt,
            blocks: [
              ...sources.flatMap(images),
              ...stripImagePromptMarkersFromTextBlocks(prompt.blocks)
            ]
          }
        ]
      : sources.map((source) => ({ ...source, blocks: images(source) }))
  }
  const first = messages[0]!
  if (first.role !== 'user') {
    return messages as NativeChatMessage[]
  }
  const blocks = stripImagePromptMarkersFromTextBlocks(first.blocks)
  return blocks === first.blocks ? (messages as NativeChatMessage[]) : [{ ...first, blocks }]
}
