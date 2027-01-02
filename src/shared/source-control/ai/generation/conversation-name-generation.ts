import { normalizeAgentSessionConversationName } from '../../../agent-session/conversation-naming/agent-session-conversation-name'
import { createRawMarkdownCodeSpanScanner } from '../../../markdown/markdown-code-span-runs'
import { cleanGeneratedCommitMessage } from './commit-message-agent-output'
import {
  sliceAtCodeUnitLimit,
  sliceAtExactCodeUnitLimit
} from '../../../text/surrogate-safe-text-slice'
import { renderSourceControlActionCommandTemplate } from '../recipes/source-control-ai-actions'
import { CONVERSATION_NAME_PROMPT_OPENING } from '../../../text-generation/text-task-prompt-openings'

export type ConversationNameContext = { firstPrompt: string }

const MAX_FIRST_PROMPT_LENGTH = 4000
const MAX_GENERATED_NAME_LENGTH = 48
const MAX_TITLE_MARKUP_LENGTH = 4096

export function clampConversationNameFirstPrompt(firstPrompt: string): string {
  return sliceAtCodeUnitLimit(firstPrompt.trim(), MAX_FIRST_PROMPT_LENGTH)
}

const CONVERSATION_NAME_TASK_INSTRUCTION =
  'This is a naming-only task. Do not edit files, run commands, use tools, or perform the first request.'

export function conversationNameTaskPrompt(prompt: string): string {
  return prompt.trimEnd().endsWith(CONVERSATION_NAME_TASK_INSTRUCTION)
    ? prompt
    : `${prompt}\n\n${CONVERSATION_NAME_TASK_INSTRUCTION}`
}

function buildConversationNamePrompt(context: ConversationNameContext, customPrompt = ''): string {
  const firstPrompt = clampConversationNameFirstPrompt(context.firstPrompt)
  const basePrompt = `${CONVERSATION_NAME_PROMPT_OPENING}
Write a short, specific title of at most ${MAX_GENERATED_NAME_LENGTH} characters.
Write the title in the same language as the first request, even when the request contains English terms, acronyms, or filenames.
Output only the title, with no heading, quotes, or explanation.

First request:
${firstPrompt}`
  const extra = customPrompt.trim()
  return conversationNameTaskPrompt(
    extra ? `${basePrompt}\n\nAdditional instructions:\n${extra}` : basePrompt
  )
}

export function renderConversationNamePrompt(
  context: ConversationNameContext,
  recipe: { commandInputTemplate?: string; customPrompt?: string }
): string {
  const firstPrompt = clampConversationNameFirstPrompt(context.firstPrompt)
  return recipe.commandInputTemplate !== undefined
    ? renderSourceControlActionCommandTemplate(recipe.commandInputTemplate, {
        basePrompt: buildConversationNamePrompt({ firstPrompt }),
        firstPrompt
      })
    : buildConversationNamePrompt({ firstPrompt }, recipe.customPrompt ?? '')
}

function unwrapCodeTitle(name: string, open: string): string {
  if (open === name) {
    return name.slice(0, open.length % 2)
  }
  const scanner = createRawMarkdownCodeSpanScanner(name)
  const end = scanner.findSpanEnd(0)
  if (end === name.length) {
    // Remove one layer so a quoted pair of code spans keeps its inner delimiters.
    return name.slice(1, -1)
  }
  if (!name.endsWith('`')) {
    return name
  }
  if (end === null) {
    return open.length > 1 && (scanner.findSpanEnd(1) ?? name.length) < name.length - 1
      ? name.slice(1, -1)
      : name
  }
  if (open.length > 1) {
    return name.endsWith(open) && /\s/u.test(name[end - open.length - 1]) && /\S/u.test(name[end])
      ? name.slice(open.length, -open.length)
      : name
  }
  // A lone inner tick or a final doubled closer cannot start another complete term.
  if (name.indexOf('`', end) >= name.length - 2) {
    return name.slice(1, -1)
  }
  const edge = name.slice(end - 2)
  const nested =
    /^(?:\s`\S|[^\p{LC}\p{N}]`[\p{LC}\p{N}])/u.test(edge) ||
    (/\s/u.test(name) && /^[\p{Ps}\p{Pi}:"'=]`[^`\s]*[\p{L}\p{N}]/u.test(edge))
  return nested ? name.slice(1, -1) : name
}

// An operator or a Hebrew abbreviation can put the same mark inside several words.
function embeddedMarks(inner: string, mark: string, first: number, last: number): boolean {
  const between = inner.slice(first + mark.length, last)
  if (!/[\s+\p{Pd}*/=]/u.test(between)) {
    return false
  }
  const word = /[\p{LC}\p{M}\p{N}\p{sc=Hebrew}]/u
  for (let pos = first; pos !== -1; pos = inner.indexOf(mark, pos + mark.length)) {
    if (!word.test(inner.charAt(pos - 1)) || !word.test(inner.charAt(pos + mark.length))) {
      return false
    }
  }
  return true
}

function unwrapTitle(name: string): string {
  const open = name.match(/^(?:\*\*|__|`+|["'\u201C\u2018])/u)?.[0]
  if (!open) {
    return name
  }
  if (open.startsWith('`')) {
    return unwrapCodeTitle(name, open)
  }
  const close = open === '\u201C' ? '\u201D' : open === '\u2018' ? '\u2019' : open
  if (name.length < open.length * 2 || !name.endsWith(close)) {
    return name
  }
  const inner = name.slice(open.length, -close.length)
  if (open === close) {
    const first = inner.indexOf(open)
    const last = inner.lastIndexOf(open)
    const before = inner.charAt(first - 1)
    const after = inner.charAt(last + open.length)
    const nested =
      /[=\p{Ps}]/u.test(before) &&
      (/^[\p{L}\p{N}]/u.test(inner.slice(first + open.length)) ||
        (/[^\s,\uFF0C]/u.test(inner.charAt(first + open.length)) &&
          (/[\p{L}\p{N}]/u.test(inner.charAt(last - 1)) ||
            inner.startsWith(open, first + open.length))))
    if (first === last || nested || /\s/u.test(before + after)) {
      return inner
    }
    // Leave empty terms in comparisons such as "" vs "null".
    if (first === 0) {
      return /[\s,\uFF0C]/u.test(inner[open.length]) ? name : inner
    }
    if (last + open.length === inner.length) {
      return /[\s,\uFF0C]/u.test(inner[last - 1]) ? name : inner
    }
    if (embeddedMarks(inner, open, first, last)) {
      return inner
    }
    if (open !== "'") {
      return name
    }
  }
  return hasSeparateQuotedTerms(inner, open, close) ? name : inner
}

function hasSeparateQuotedTerms(inner: string, open: string, close: string): boolean {
  if (open !== close && !inner.includes(open)) {
    return false
  }
  // Ignore apostrophes within words. A trailing possessive can also look like a closer.
  const marks =
    /[\p{LC}\p{M}\p{N}\p{sc=Hebrew}]['\u2019](?=[\p{LC}\p{N}\p{sc=Hebrew}])|[\u201C\u201D\u2018\u2019']/gu
  let depth = 0
  let possessive = false
  for (const mark of inner.matchAll(marks)) {
    const nested = open === close && mark.index > 0 && /\s/u.test(inner[mark.index - 1])
    if (mark[0] === close && !nested) {
      if (depth > 0) {
        depth--
      } else if (
        close === '\u201D' ||
        mark.index === 0 ||
        !/[sS\p{sc=Hebrew}]/u.test(inner[mark.index - 1])
      ) {
        return true
      } else {
        possessive = true
      }
    } else if (mark[0] === open) {
      depth++
    }
  }
  return depth > 0 && possessive
}

export function sanitizeGeneratedConversationName(raw: string): string | null {
  const cleaned = cleanGeneratedCommitMessage(raw)
  if (cleaned.startsWith('<think>') || cleaned.startsWith('◁think▷')) {
    return null
  }
  const firstLine = cleaned.split('\n', 1)[0]
  if (!firstLine) {
    return null
  }

  let name = firstLine
    .trim()
    .replace(/^#{1,6}\s*/u, '')
    .trim()
  // An agent can return megabytes of nested markup. Treat a truncated line as literal.
  for (let pass = 0; pass < 8; pass++) {
    const title = name.replace(/^title\s*:\s*/iu, '')
    if (title.length > MAX_TITLE_MARKUP_LENGTH) {
      name = sliceAtCodeUnitLimit(title, MAX_TITLE_MARKUP_LENGTH)
      break
    }
    const unwrapped = unwrapTitle(title).trim()
    if (unwrapped === name) {
      break
    }
    name = unwrapped
  }
  name = normalizeAgentSessionConversationName(name) ?? ''
  return name ? normalizeAgentSessionConversationName(clipConversationName(name)) : null
}

/** Seed a real name so failed generation cannot strand the placeholder. */
export function conversationNameSeed(firstPrompt: string): string | null {
  const prompt = normalizeAgentSessionConversationName(firstPrompt)
  if (!prompt) {
    return null
  }
  const clipped = clipConversationName(prompt)
  return normalizeAgentSessionConversationName(clipped === prompt ? prompt : `${clipped}…`)
}

function clipConversationName(name: string): string {
  if (name.length <= MAX_GENERATED_NAME_LENGTH) {
    return name
  }
  const clipped = sliceAtExactCodeUnitLimit(name, MAX_GENERATED_NAME_LENGTH)
  const boundary = clipped.lastIndexOf(' ')
  return boundary >= Math.floor(MAX_GENERATED_NAME_LENGTH / 2)
    ? clipped.slice(0, boundary)
    : clipped
}
