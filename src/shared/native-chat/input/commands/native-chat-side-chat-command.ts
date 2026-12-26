// `/side` and its alias `/btw`: ask a side question in a fork beside the chat, shared by desktop and phone.

import { agentSessionInteractionCommand } from '../../../agent-session/options/permissions/agent-session-interaction-mode'
import type { SlashCommandSuggestion } from './native-chat-slash-commands'
import {
  afterLineBreak,
  hasValidQuoteIndent,
  isWhitespaceAt,
  matchExactTokenAt,
  matchSideChatCommand,
  matchSideCommandTokenAt,
  nextLineEnd,
  scanQuoteContinuation,
  skipLeadingWhitespace
} from './native-chat-side-chat-quote-scan'

export const NATIVE_CHAT_SIDE_CHAT_COMMANDS = ['side', 'btw'] as const

export function isNativeChatSideChatCommand(
  name: string | null
): name is (typeof NATIVE_CHAT_SIDE_CHAT_COMMANDS)[number] {
  return NATIVE_CHAT_SIDE_CHAT_COMMANDS.some((command) => command === name)
}

const LINE_BREAK = /\r\n|[\r\n\u2028\u2029]/g

/** `/side [question]` or `/btw [question]` alone, or after leading quote blocks and a blank line. */
export function parseNativeChatSideChatDraft(draft: string): { question: string } | null {
  const matched = matchSideChatCommand(draft)
  if (!matched) {
    return null
  }
  const rawQuestion = draft.slice(matched.tokenEnd).trim()
  if (matched.quoteStart === -1) {
    return { question: rawQuestion }
  }
  const quote = draft
    .slice(matched.quoteStart, matched.quoteEnd)
    .replace(LINE_BREAK, '\n')
    .trimEnd()
  const question = rawQuestion.replace(LINE_BREAK, '\n')
  return { question: question ? `${quote}\n\n${question}` : quote }
}

/** The `/side` or `/btw` command token of a side-chat draft (including after quotes), or null. */
export function nativeChatSideChatCommandToken(draft: string): string | null {
  return matchSideChatCommand(draft)?.token ?? null
}

/** The leading slash token (after optional whitespace) or quote-prefixed `/side`/`/btw` token and its offset. */
export function nativeChatCommandTokenPosition(
  draft: string
): { token: string; tokenStart: number } | null {
  const { index } = skipLeadingWhitespace(draft)
  if (index >= draft.length) {
    return null
  }
  if (draft.charCodeAt(index) === 47) {
    let end = index + 1
    while (end < draft.length && !isWhitespaceAt(draft, end)) {
      end++
    }
    return { token: draft.slice(index, end), tokenStart: index }
  }
  const matched = matchSideChatCommand(draft)
  return matched ? { token: matched.token, tokenStart: matched.tokenStart } : null
}

/** True when `offset` starts the draft's command token (leading after optional whitespace, or below quotes). */
export function isNativeChatCommandPosition(draft: string, offset: number): boolean {
  if (offset < 0 || offset > draft.length) {
    return false
  }
  const { index, lineStart } = skipLeadingWhitespace(draft)
  if (offset <= index) {
    return offset === index
  }
  if (matchSideChatCommand(draft)?.tokenStart === offset) {
    return true
  }
  if (draft.charCodeAt(index) !== 62 || !hasValidQuoteIndent(draft, lineStart, index)) {
    return false
  }
  const firstQuoteEnd = nextLineEnd(draft, index + 1)
  const scan = scanQuoteContinuation(
    draft,
    afterLineBreak(draft, firstQuoteEnd),
    lineStart,
    firstQuoteEnd,
    false
  )
  return scan.cmdStart === offset && matchSideCommandTokenAt(draft, scan.cmdStart) !== -1
}

/** Whether a skill at `offset` leads the prompt its agent gets: first in the draft, or first after an
 *  unquoted `/btw` or `/side`, whose question opens the fork. `interactionModeAgent` is set when Send
 *  takes that agent's `/plan` or `/default` off the prompt, so a skill right after one leads too. */
export function isNativeChatLeadingSkillPosition(
  draft: string,
  offset: number,
  interactionModeAgent?: string
): boolean {
  if (offset <= skipLeadingWhitespace(draft).index) {
    return true
  }
  if (
    interactionModeAgent !== undefined &&
    isWhitespaceAt(draft, offset - 1) &&
    agentSessionInteractionCommand(interactionModeAgent, draft.slice(0, offset)) !== null
  ) {
    return true
  }
  const command = matchSideChatCommand(draft)
  return (
    command?.quoteStart === -1 &&
    command.tokenEnd < offset &&
    draft.slice(command.tokenEnd, offset).trim() === ''
  )
}

/** True while a picked skill token still occupies the command position (leading, or below quotes across separator edits). */
export function isNativeChatPickedSkillDraft(
  skillOrigin: string | null | undefined,
  draft: string,
  hasSkillAt?: (offset: number, token: string) => boolean
): boolean {
  if (!skillOrigin) {
    return false
  }
  const { index, lineStart } = skipLeadingWhitespace(draft)
  if (index >= draft.length) {
    return false
  }
  if (matchExactTokenAt(draft, index, skillOrigin)) {
    return !hasSkillAt || hasSkillAt(index, skillOrigin)
  }
  if (
    !skillOrigin.startsWith('/') ||
    !isNativeChatSideChatCommand(skillOrigin.slice(1).toLowerCase())
  ) {
    return false
  }
  const command = matchSideChatCommand(draft)
  if (command) {
    return (
      command.token === skillOrigin && (!hasSkillAt || hasSkillAt(command.tokenStart, skillOrigin))
    )
  }
  if (draft.charCodeAt(index) !== 62 || !hasValidQuoteIndent(draft, lineStart, index)) {
    return false
  }
  let line = afterLineBreak(draft, nextLineEnd(draft, index + 1))
  while (line < draft.length) {
    let cursor = line
    let spaces = 0
    while (cursor < draft.length && spaces < 3 && draft.charCodeAt(cursor) === 32) {
      spaces++
      cursor++
    }
    if (
      cursor < draft.length &&
      draft.charCodeAt(cursor) !== 62 &&
      matchExactTokenAt(draft, cursor, skillOrigin) &&
      (!hasSkillAt || hasSkillAt(cursor, skillOrigin))
    ) {
      return true
    }
    line = afterLineBreak(draft, nextLineEnd(draft, cursor))
  }
  return false
}

/** Orca's rows replace the agent's own `side` and `btw`; while unavailable they say why. */
export function withNativeChatSideChatCommands(
  commands: readonly SlashCommandSuggestion[],
  copy: { side: string; btw: string; argumentHint: string; unavailableReason: string | null }
): SlashCommandSuggestion[] {
  const rows = NATIVE_CHAT_SIDE_CHAT_COMMANDS.map((name): SlashCommandSuggestion => ({
    name,
    description: copy.unavailableReason ?? copy[name],
    argumentHint: copy.argumentHint,
    orcaOwned: true
  }))
  // Ahead of the agent's own, as Orca's built-ins are, so a long catalog never pushes them out.
  return [...rows, ...commands.filter(({ name }) => !isNativeChatSideChatCommand(name))]
}
