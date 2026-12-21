import type { AgentJournalMessageItem } from '../../journal/agent-session-journal-types'
import type { OrchestrationMailContent } from '../../journal/agent-session-message-source'
import { isInternalMailPayload } from './mail-payload-display-text'
import {
  computeMailFencedLines,
  findNextMailSeparator,
  isClosedMailNote,
  isCompletePayloadEnvelope,
  isMailBannerAt,
  isMailPaddingLine,
  MAIL_AGENT_PREFIX,
  MAIL_BANNER_SEPARATOR,
  MAIL_FOLLOW_UP,
  MAIL_ITEM_HINT_PREFIX,
  MAIL_ORCA_NOTE_PREFIX,
  MAIL_PAYLOAD_PREFIX,
  singleMailTextBlockIndex
} from './orchestration-mail-banner-fallback'

type TextRemoval = { start: number; end: number; messageIndex?: number }

function lineOffsets(lines: readonly string[]): number[] {
  const offsets: number[] = []
  let cursor = 0
  for (const line of lines) {
    offsets.push(cursor)
    cursor += line.length + 1
  }
  return offsets
}

function payloadLineRemoval(
  text: string,
  payloadStart: number,
  payloadEnd: number
): { start: number; end: number } | null {
  if (
    !Number.isSafeInteger(payloadStart) ||
    !Number.isSafeInteger(payloadEnd) ||
    payloadStart < MAIL_PAYLOAD_PREFIX.length ||
    payloadEnd < payloadStart ||
    payloadEnd >= text.length
  ) {
    return null
  }
  const start = payloadStart - MAIL_PAYLOAD_PREFIX.length
  if (text.slice(start, payloadStart) !== MAIL_PAYLOAD_PREFIX || text[payloadEnd] !== ']') {
    return null
  }
  if (start > 0 && text[start - 1] !== '\n') {
    return null
  }
  const end = payloadEnd + 1
  if (end < text.length && text[end] !== '\n') {
    return null
  }
  return end < text.length ? { start, end: end + 1 } : { start: start > 0 ? start - 1 : start, end }
}

function collectFallbackPayloadRemovals(text: string): TextRemoval[] {
  const lines = text.split('\n')
  const { fenced } = computeMailFencedLines(lines)
  const offsets = lineOffsets(lines)
  const removals: TextRemoval[] = []
  let index = 0
  while (index < lines.length && isMailPaddingLine(lines[index]!, false)) {
    index += 1
  }
  if (!isMailBannerAt(lines, index)) {
    return []
  }
  while (index < lines.length && isMailBannerAt(lines, index)) {
    index += 2
    const bodyStart = index
    const { separatorIndex, nextBannerIndex } = findNextMailSeparator(
      lines,
      bodyStart,
      fenced,
      false
    )
    let end = separatorIndex
    if (
      end > bodyStart &&
      !fenced[end - 1] &&
      isClosedMailNote(lines[end - 1]!, MAIL_ITEM_HINT_PREFIX)
    ) {
      end -= 1
    }
    const action = lines[end - 1]
    if (
      end > bodyStart &&
      !fenced[end - 1] &&
      action?.endsWith(']') &&
      (MAIL_FOLLOW_UP.test(action) ||
        action === '[For your information: there is nothing to answer]')
    ) {
      end -= 1
    }
    if (end > bodyStart && !fenced[end - 1] && lines[end - 1]!.endsWith(']')) {
      for (let i = end - 1; i >= bodyStart; i -= 1) {
        if (fenced[i]) {
          continue
        }
        const line = lines[i]!
        if (!line.startsWith(MAIL_PAYLOAD_PREFIX)) {
          continue
        }
        const rawBlock = lines.slice(i, end).join('\n')
        if (isCompletePayloadEnvelope(rawBlock)) {
          const pStart = offsets[i]! + MAIL_PAYLOAD_PREFIX.length
          const pEnd = offsets[end - 1]! + lines[end - 1]!.length - 1
          if (isInternalMailPayload(text.slice(pStart, pEnd))) {
            const span = payloadLineRemoval(text, pStart, pEnd)
            if (span) {
              removals.push(span)
            }
          }
        }
        break
      }
    }
    index = nextBannerIndex
  }
  return removals
}

function collectTrailingMailNoteRemoval(text: string, minEnd: number): TextRemoval | null {
  const lines = text.split('\n')
  const offsets = lineOffsets(lines)
  let end = lines.length
  while (end > 0 && !lines[end - 1]!.trim()) {
    end -= 1
  }
  let noteStart = end
  while (
    noteStart > 0 &&
    (isClosedMailNote(lines[noteStart - 1]!, MAIL_AGENT_PREFIX) ||
      isClosedMailNote(lines[noteStart - 1]!, MAIL_ORCA_NOTE_PREFIX))
  ) {
    noteStart -= 1
  }
  if (noteStart === end) {
    return null
  }
  let cutLine = noteStart
  while (cutLine > 0 && !lines[cutLine - 1]!.trim()) {
    cutLine -= 1
  }
  if (cutLine === 0 || lines[cutLine - 1] !== MAIL_BANNER_SEPARATOR) {
    return null
  }
  const start = offsets[cutLine - 1]! + lines[cutLine - 1]!.length
  return start < minEnd ? null : { start, end: text.length }
}

function shiftRange(
  range: readonly [number, number],
  removals: readonly TextRemoval[]
): readonly [number, number] | undefined {
  const [start, end] = range
  let shift = 0
  for (const removal of removals) {
    if (removal.end <= start) {
      shift += removal.end - removal.start
    } else if (removal.start < end) {
      return undefined
    } else {
      break
    }
  }
  return [start - shift, end - shift]
}

/** Remove Orca internal `[Payload: ...]` lines and trailing agent-mail notes from a `mail-notice`
 *  wire copy before truncation, keeping content offsets valid and non-internal content intact. */
export function withoutInternalMailPayloads(
  body: AgentJournalMessageItem
): AgentJournalMessageItem {
  const orchestration = body.from?.orchestration
  if (orchestration?.message !== 'mail-notice') {
    return body
  }
  const textIndex = singleMailTextBlockIndex(body.blocks)
  const textBlock = textIndex === -1 ? undefined : body.blocks[textIndex]
  if (textBlock?.type !== 'text') {
    return body
  }
  const text = textBlock.text
  const removals: TextRemoval[] = []
  let sawAnyPayloadRange = false
  let maxContentEnd = 0
  for (const [messageIndex, member] of orchestration.messages.entries()) {
    const content = member.content
    if (!content) {
      continue
    }
    maxContentEnd = Math.max(
      maxContentEnd,
      content.subject[1],
      content.body?.[1] ?? 0,
      content.payload?.[1] ?? 0
    )
    if (!content.payload) {
      continue
    }
    sawAnyPayloadRange = true
    const [pStart, pEnd] = content.payload
    if (pStart < 0 || pEnd < pStart || pEnd > text.length) {
      continue
    }
    if (isInternalMailPayload(text.slice(pStart, pEnd))) {
      const span = payloadLineRemoval(text, pStart, pEnd)
      if (span) {
        removals.push({ ...span, messageIndex })
      }
    }
  }
  if (!sawAnyPayloadRange) {
    removals.push(...collectFallbackPayloadRemovals(text))
  }
  const trailingNote = collectTrailingMailNoteRemoval(text, maxContentEnd)
  if (trailingNote) {
    removals.push(trailingNote)
  }
  if (removals.length === 0) {
    return body
  }
  removals.sort((a, b) => a.start - b.start)
  const accepted: TextRemoval[] = []
  let lastEnd = 0
  for (const removal of removals) {
    if (removal.start >= lastEnd) {
      accepted.push(removal)
      lastEnd = removal.end
    }
  }
  if (accepted.length === 0) {
    return body
  }
  const removedMessages = new Set(
    accepted.flatMap((removal) =>
      removal.messageIndex === undefined ? [] : [removal.messageIndex]
    )
  )
  let nextText = ''
  let cursor = 0
  for (const removal of accepted) {
    nextText += text.slice(cursor, removal.start)
    cursor = removal.end
  }
  nextText += text.slice(cursor)
  const nextMessages = orchestration.messages.map((member, messageIndex) => {
    if (!member.content) {
      return member
    }
    const subject = shiftRange(member.content.subject, accepted)
    if (!subject) {
      const { content: _dropped, ...rest } = member
      return rest
    }
    const bodyRange = member.content.body ? shiftRange(member.content.body, accepted) : undefined
    const payloadRange =
      member.content.payload && !removedMessages.has(messageIndex)
        ? shiftRange(member.content.payload, accepted)
        : undefined
    const content: OrchestrationMailContent = {
      subject,
      ...(bodyRange ? { body: bodyRange } : {}),
      ...(payloadRange ? { payload: payloadRange } : {})
    }
    return { ...member, content }
  })
  const nextBlocks = body.blocks.map((block, index) =>
    index === textIndex ? { ...textBlock, text: nextText } : block
  )
  return {
    ...body,
    blocks: nextBlocks,
    from: {
      ...body.from!,
      orchestration: {
        ...orchestration,
        messages: nextMessages
      }
    }
  }
}
