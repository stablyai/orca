import { normalizeAgentSessionConversationName } from '../../../agent-session/conversation-naming/agent-session-conversation-name'
import { cleanGeneratedCommitMessage } from './commit-message-agent-output'
import { sliceAtCodeUnitLimit } from '../../../text/surrogate-safe-text-slice'
import { renderSourceControlActionCommandTemplate } from '../recipes/source-control-ai-actions'
import { CONVERSATION_NAME_PROMPT_OPENING } from '../../../text-generation/text-task-prompt-openings'

export type ConversationNameContext = { firstPrompt: string }

const MAX_FIRST_PROMPT_LENGTH = 4000
const MAX_GENERATED_NAME_LENGTH = 48

export function clampConversationNameFirstPrompt(firstPrompt: string): string {
  return sliceAtCodeUnitLimit(firstPrompt.trim(), MAX_FIRST_PROMPT_LENGTH)
}

export const CONVERSATION_NAME_TASK_INSTRUCTION =
  'This is a naming-only task. Do not edit files, run commands, use tools, or perform the first request.'

export function conversationNameTaskPrompt(prompt: string): string {
  return prompt.trimEnd().endsWith(CONVERSATION_NAME_TASK_INSTRUCTION)
    ? prompt
    : `${prompt}\n\n${CONVERSATION_NAME_TASK_INSTRUCTION}`
}

export function buildConversationNamePrompt(
  context: ConversationNameContext,
  customPrompt = ''
): string {
  const firstPrompt = clampConversationNameFirstPrompt(context.firstPrompt)
  const basePrompt = `${CONVERSATION_NAME_PROMPT_OPENING}
Write a short, specific title of at most ${MAX_GENERATED_NAME_LENGTH} characters.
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

export function sanitizeGeneratedConversationName(raw: string): string | null {
  const cleaned = cleanGeneratedCommitMessage(raw)
  if (cleaned.startsWith('<think>') || cleaned.startsWith('◁think▷')) {
    return null
  }
  const firstLine = cleaned.split(/\r?\n/u).find((line) => line.trim().length > 0)
  if (!firstLine) {
    return null
  }

  let name = firstLine
    .trim()
    .replace(/^#{1,6}\s*/u, '')
    .trim()
  for (;;) {
    const unwrapped = unwrapOuterDelimiters(name)
      .replace(/^title\s*:\s*/iu, '')
      .trim()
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
  const clipped = sliceAtCodeUnitLimit(name, MAX_GENERATED_NAME_LENGTH)
  const boundary = clipped.lastIndexOf(' ')
  return boundary >= Math.floor(MAX_GENERATED_NAME_LENGTH / 2)
    ? clipped.slice(0, boundary)
    : clipped
}

const WORD_CHAR = /[\p{L}\p{N}]/u
const NON_APOSTROPHE_SINGLE_QUOTE = /(?<![\p{L}\p{N}])'|'(?![\p{L}\p{N}])/u

function unwrapOuterDelimiters(value: string): string {
  let result = unwrapSymmetricDelimiter(value, '**')
  result = unwrapSymmetricDelimiter(result, '__')
  result = unwrapSymmetricDelimiter(result, '"')
  result = unwrapSymmetricDelimiter(result, '`')
  result = unwrapSingleQuotes(result)
  result = unwrapPairedDelimiter(result, '\u201C', '\u201D')
  result = unwrapPairedDelimiter(result, '\u2018', '\u2019', true)
  return result
}

function unwrapSymmetricDelimiter(value: string, delimiter: string): string {
  if (
    value.length < delimiter.length * 2 ||
    !value.startsWith(delimiter) ||
    !value.endsWith(delimiter)
  ) {
    return value
  }
  const inner = value.slice(delimiter.length, value.length - delimiter.length)
  return inner.includes(delimiter) ? value : inner
}

function unwrapSingleQuotes(value: string): string {
  if (value.length < 2 || !value.startsWith("'") || !value.endsWith("'")) {
    return value
  }
  const inner = value.slice(1, -1)
  return NON_APOSTROPHE_SINGLE_QUOTE.test(inner) ? value : inner
}

function unwrapPairedDelimiter(
  value: string,
  open: string,
  close: string,
  apostropheAware = false
): string {
  if (value.length < 2 || !value.startsWith(open) || !value.endsWith(close)) {
    return value
  }
  let depth = 0
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i]
    if (ch === open) {
      depth += 1
    } else if (ch === close) {
      if (
        apostropheAware &&
        i > 0 &&
        i < value.length - 1 &&
        WORD_CHAR.test(value[i - 1]) &&
        WORD_CHAR.test(value[i + 1])
      ) {
        continue
      }
      depth -= 1
      if (depth === 0 && i < value.length - 1) {
        return value
      }
    }
  }
  return depth === 0 ? value.slice(1, -1) : value
}
