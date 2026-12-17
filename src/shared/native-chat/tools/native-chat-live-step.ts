// The live trailing run's running step: value-equal facts, so output revisions format nothing.

import type { NativeChatMessage, NativeChatToolCallBlock } from '../native-chat-types'
import { deriveNativeChatRowContent } from '../transcript/row-content/native-chat-row-content'
import { nativeChatWorkRunEntries } from '../transcript/folding/native-chat-work-run'
import {
  describeNativeChatActiveTurnLabel,
  type NativeChatActiveTurnLabel
} from '../transcript/turns/native-chat-turn-status'
import type { NativeChatLiveLine } from '../transcript/row-content/native-chat-live-line'
import { nativeChatToolCategory, type NativeChatToolCategory } from './native-chat-tool-icon'
import { nativeChatFullCommand } from './native-chat-tool-input-text'
import { nativeChatToolRunHeader, type NativeChatLiveStep } from './native-chat-tool-run-header'
import {
  nativeChatToolRunSentence,
  type NativeChatToolRunSentenceWords
} from './native-chat-tool-run-sentence'
import { briefToolArg, toolFilePath } from './native-chat-tool-summary'

export type NativeChatLiveStepFacts = {
  /** Every fact the words read, as primitives: equal keys format equal words. */
  key: string
  calls: readonly NativeChatToolCallBlock[]
  /** The newest call's command first line or target. */
  newestText: string | null
  newestCategory: NativeChatToolCategory
  /** Full commands or paths, newline-joined. */
  title: string | null
  startedAt: number | null
}

export type NativeChatLiveStepWords = NativeChatToolRunSentenceWords & {
  runningPreview: (preview: string) => string
  editing: (target: string) => string
  detail: (label: string, detail: string) => string
}

function callFacts(call: NativeChatToolCallBlock): {
  category: NativeChatToolCategory
  text: string | null
  title: string | null
} {
  const category = nativeChatToolCategory(call.name, call.mcpIdentity, call.input) ?? 'other'
  const command = nativeChatFullCommand(call.input)
  if (category === 'fileChange') {
    const path = toolFilePath(call.input)
    return { category, text: path ? briefToolArg({ path }) || null : null, title: path }
  }
  if (category === 'mcpToolCall' && call.mcpIdentity) {
    const { server, tool } = call.mcpIdentity
    return { category, text: `${server}/${tool}`, title: null }
  }
  const text = command?.split('\n', 1)[0]?.trim() || briefToolArg(call.input) || null
  return { category, text, title: command ?? toolFilePath(call.input) }
}

export function nativeChatLiveStepFacts(step: NativeChatLiveStep): NativeChatLiveStepFacts {
  const facts = step.calls.map(callFacts)
  const newest = facts.at(-1)!
  const titles = facts.flatMap((fact) => (fact.title ? [fact.title] : []))
  return {
    key: JSON.stringify([
      step.startedAt,
      step.calls.map((call, index) => [call.callId, call.name, facts[index]!.category]),
      newest.text,
      titles
    ]),
    calls: step.calls,
    newestText: newest.text,
    newestCategory: newest.category,
    title: titles.length > 0 ? titles.join('\n') : null,
    startedAt: step.startedAt
  }
}

/** "Running npm test", "Editing greet.py", else the live sentence and the newest call's words. */
export function nativeChatLiveStepLabel(
  facts: NativeChatLiveStepFacts,
  words: NativeChatLiveStepWords
): string {
  const text = facts.newestText
  if (facts.calls.length === 1 && text) {
    if (facts.newestCategory === 'unknown') {
      return words.runningPreview(text)
    }
    if (facts.newestCategory === 'fileChange') {
      return words.editing(text)
    }
  }
  const sentence = nativeChatToolRunSentence(facts.calls, { live: true }, words) ?? ''
  return text ? words.detail(sentence, text) : sentence
}

/** Formats only when the facts key or the words' revision changes. */
export function createNativeChatLiveStepLabeler(): (
  facts: NativeChatLiveStepFacts,
  words: NativeChatLiveStepWords,
  revision: unknown
) => string {
  let last: { key: string; revision: unknown; label: string } | null = null
  return (facts, words, revision) => {
    if (last?.key !== facts.key || last.revision !== revision) {
      last = { key: facts.key, revision, label: nativeChatLiveStepLabel(facts, words) }
    }
    return last.label
  }
}

/** Thinking, from status or a provider reasoning heading, shows how long it has run. */
export function nativeChatLiveLineShowsThinkingClock(
  resolved: NativeChatActiveTurnLabel,
  thinking: boolean
): boolean {
  return (
    (resolved.source === 'status' && resolved.key === 'thinking') ||
    (resolved.source === 'activity' && thinking)
  )
}

/** Only the generic "Working…" yields to a run that names its running call. */
export function nativeChatLiveLineIsGenericWorking(line: NativeChatLiveLine): boolean {
  const resolved = describeNativeChatActiveTurnLabel(line)
  return resolved.source === 'status' && resolved.key === 'working'
}

type NativeChatTrailingRunSlot = {
  kind: string
  trailingRun?: boolean
  activeTurnIsWorking?: boolean
  drawsMessage?: boolean
  folded?: boolean
  message?: NativeChatMessage
  workRun?: readonly NativeChatMessage[]
  /** Folds, note clusters and receipts draw no tool run of their own. */
  updates?: readonly unknown[]
  itemNotes?: readonly unknown[]
  receipt?: unknown
}

/** The drawn trailing run, grouped or one row, as its tool run header reads it: naming a running
 *  call ('step', including a lifecycle-less call it names as running), between structured calls
 *  ('gap'), or neither. */
export function nativeChatTrailingRunLive(
  slots: readonly NativeChatTrailingRunSlot[]
): 'step' | 'gap' | null {
  const slot = slots.findLast((candidate) => candidate.kind === 'message' && candidate.trailingRun)
  if (
    !slot?.message ||
    !slot.activeTurnIsWorking ||
    !slot.drawsMessage ||
    slot.folded ||
    slot.updates?.length ||
    slot.itemNotes?.length ||
    slot.receipt !== undefined
  ) {
    return null
  }
  const blocks = slot.workRun
    ? nativeChatWorkRunEntries(slot.workRun).blocks
    : deriveNativeChatRowContent(slot.message.blocks).tools
  const header = nativeChatToolRunHeader(blocks, {
    activeTurnIsWorking: true,
    trailing: true,
    skipLatestLabel: true
  })
  return header.step || header.latestCallLabel !== null ? 'step' : header.gap ? 'gap' : null
}

/** The newest row the turn drew: reasoning starting or ending is not new content, and a queued or
 *  unsent send sorts after the reply it waits on. */
export function nativeChatContentTail(
  messages: readonly NativeChatMessage[]
): NativeChatMessage | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!
    if (
      message.role !== 'reasoning' &&
      message.role !== 'system' &&
      !message.unsent &&
      !message.queued &&
      message.pendingSend !== 'queued'
    ) {
      return message
    }
  }
  return undefined
}

/** The turn's newest drawn row, reasoning included, is a run's tool work rather than reply text. */
export function nativeChatRunEndsTurn(messages: readonly NativeChatMessage[]): boolean {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!
    if (
      message.role !== 'system' &&
      !message.unsent &&
      !message.queued &&
      message.pendingSend !== 'queued'
    ) {
      return message.role === 'assistant' && !nativeChatTailShowsText(message)
    }
  }
  return false
}

/** What the newest row has shown so far: it changes on every streamed frame, read in O(1). */
export function nativeChatTailRowKey(message: NativeChatMessage | undefined): string {
  if (!message) {
    return ''
  }
  const last = message.blocks.at(-1)
  const textLength = last && 'text' in last && typeof last.text === 'string' ? last.text.length : 0
  return `${message.id}\u0000${message.blocks.length}\u0000${textLength}`
}

/** The row ends in reply text it draws; images the reply attaches after it count as its end. */
export function nativeChatTailShowsText(message: NativeChatMessage | undefined): boolean {
  const last = message?.blocks.findLast((block) => block.type !== 'image-ref')
  return message?.role === 'assistant' && last?.type === 'text' && last.text.length > 0
}
