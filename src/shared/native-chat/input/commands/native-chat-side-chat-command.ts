// `/side` and its alias `/btw`: ask a side question in a fork beside the chat, shared by desktop and phone.

import type { SlashCommandSuggestion } from './native-chat-slash-commands'

export const NATIVE_CHAT_SIDE_CHAT_COMMANDS = ['side', 'btw'] as const

export function isNativeChatSideChatCommand(
  name: string | null
): name is (typeof NATIVE_CHAT_SIDE_CHAT_COMMANDS)[number] {
  return NATIVE_CHAT_SIDE_CHAT_COMMANDS.some((command) => command === name)
}

const SIDE_CHAT_COMMAND = /^(\/(?:side|btw))(?:\s+([\s\S]*))?$/i
const LINE_BREAK = /\r\n|[\r\n\u2028\u2029]/g

function isLineBreakCode(code: number): boolean {
  return code === 10 || code === 13 || code === 0x2028 || code === 0x2029
}

function nextLineEnd(text: string, start: number): number {
  let cursor = start
  while (cursor < text.length && !isLineBreakCode(text.charCodeAt(cursor))) {
    cursor++
  }
  return cursor
}

function afterLineBreak(text: string, lineEnd: number): number {
  if (lineEnd >= text.length) {
    return lineEnd
  }
  return text.charCodeAt(lineEnd) === 13 && text.charCodeAt(lineEnd + 1) === 10
    ? lineEnd + 2
    : lineEnd + 1
}

function isHorizontalWhitespace(text: string, index: number): boolean {
  const code = text.charCodeAt(index)
  if (code === 32 || code === 9 || code === 11 || code === 12) {
    return true
  }
  return code > 127 && !isLineBreakCode(code) && /\s/.test(text[index])
}

function isBlankRange(text: string, start: number, end: number): boolean {
  for (let i = start; i < end; i++) {
    if (!isHorizontalWhitespace(text, i)) {
      return false
    }
  }
  return true
}

function isBlockquoteRange(text: string, start: number, end: number): boolean {
  let spaces = 0
  let i = start
  while (i < end && spaces < 3 && text.charCodeAt(i) === 32) {
    spaces++
    i++
  }
  return i < end && text.charCodeAt(i) === 62
}

function matchSideChatDraft(draft: string): {
  token: string
  tokenStart: number
  quoteStart: number
  quoteEnd: number
  rawQuestion: string
} | null {
  const trimmed = draft.trim()
  const direct = SIDE_CHAT_COMMAND.exec(trimmed)
  if (direct) {
    return {
      token: direct[1],
      tokenStart: draft.indexOf('/'),
      quoteStart: -1,
      quoteEnd: -1,
      rawQuestion: direct[2]?.trim() ?? ''
    }
  }
  if (!trimmed.startsWith('>')) {
    return null
  }
  let lineStart = 0
  while (lineStart < draft.length) {
    const lineEnd = nextLineEnd(draft, lineStart)
    if (!isBlankRange(draft, lineStart, lineEnd)) {
      break
    }
    lineStart = afterLineBreak(draft, lineEnd)
  }
  const quoteStart = lineStart
  let quoteEnd = -1
  let sawBlankAfterQuote = false
  while (lineStart < draft.length) {
    const lineEnd = nextLineEnd(draft, lineStart)
    if (isBlockquoteRange(draft, lineStart, lineEnd)) {
      quoteEnd = lineEnd
      sawBlankAfterQuote = false
      lineStart = afterLineBreak(draft, lineEnd)
      continue
    }
    if (isBlankRange(draft, lineStart, lineEnd)) {
      sawBlankAfterQuote = true
      lineStart = afterLineBreak(draft, lineEnd)
      continue
    }
    break
  }
  if (quoteEnd === -1 || !sawBlankAfterQuote || lineStart >= draft.length) {
    return null
  }
  // Keep CommonMark's 0-3 space indent limit so 4-space or tab-indented code examples stay text.
  let cmdStart = lineStart
  let spaces = 0
  while (cmdStart < draft.length && spaces < 3 && draft.charCodeAt(cmdStart) === 32) {
    spaces++
    cmdStart++
  }
  if (draft.charCodeAt(cmdStart) !== 47) {
    return null
  }
  const match = SIDE_CHAT_COMMAND.exec(draft.slice(cmdStart).trimEnd())
  if (!match) {
    return null
  }
  return {
    token: match[1],
    tokenStart: cmdStart,
    quoteStart,
    quoteEnd,
    rawQuestion: match[2]?.trim() ?? ''
  }
}

/** `/side [question]` or `/btw [question]` alone, or after leading quote blocks and a blank line. */
export function parseNativeChatSideChatDraft(draft: string): { question: string } | null {
  const matched = matchSideChatDraft(draft)
  if (!matched) {
    return null
  }
  if (matched.quoteStart === -1) {
    return { question: matched.rawQuestion }
  }
  const quote = draft
    .slice(matched.quoteStart, matched.quoteEnd)
    .replace(LINE_BREAK, '\n')
    .trimEnd()
  const question = matched.rawQuestion.replace(LINE_BREAK, '\n')
  return { question: question ? `${quote}\n\n${question}` : quote }
}

/** The `/side` or `/btw` command token of a side-chat draft (including after quotes), or null. */
export function nativeChatSideChatCommandToken(draft: string): string | null {
  return matchSideChatDraft(draft)?.token ?? null
}

/** True when `offset` starts the draft's command token (leading or quote-prefixed `/side`/`/btw`). */
export function isNativeChatCommandPosition(draft: string, offset: number): boolean {
  return offset === 0 || matchSideChatDraft(draft)?.tokenStart === offset
}

/** True while a picked skill token still occupies the command position (leading, or after quotes). */
export function isNativeChatPickedSkillDraft(
  skillOrigin: string | null | undefined,
  draft: string
): boolean {
  if (!skillOrigin) {
    return false
  }
  return skillOrigin === (nativeChatSideChatCommandToken(draft) ?? draft.split(/\s/, 1)[0] ?? '')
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
