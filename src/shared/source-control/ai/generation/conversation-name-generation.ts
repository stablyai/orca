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

const NAME_WRAPPERS = [
  ['**', '**'],
  ['__', '__'],
  ['"', '"'],
  ["'", "'"],
  ['`', '`'],
  ['\u201C', '\u201D'],
  ['\u2018', '\u2019']
] as const

/** Keeps the marks when they belong to separate spans at each end, as in `a` vs `b`. */
function unwrapName(value: string, open: string, close: string): string {
  if (
    value.length < open.length + close.length ||
    !value.startsWith(open) ||
    !value.endsWith(close)
  ) {
    return value
  }
  const inner = value.slice(open.length, -close.length)
  const firstClose = inner.indexOf(close)
  const lastOpen = inner.lastIndexOf(open)
  const separateSpans =
    firstClose > 0 &&
    lastOpen > firstClose &&
    inner.indexOf(open) >= firstClose &&
    /\S$/u.test(inner.slice(0, firstClose)) &&
    !/^[\p{L}\p{N}]/u.test(inner.slice(firstClose + close.length)) &&
    !/[\p{L}\p{N}]$/u.test(inner.slice(0, lastOpen)) &&
    /^\S/u.test(inner.slice(lastOpen + open.length))
  return separateSpans ? value : inner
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
    const unwrapped = NAME_WRAPPERS.reduce(
      (value, [open, close]) => unwrapName(value, open, close),
      name
    )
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
