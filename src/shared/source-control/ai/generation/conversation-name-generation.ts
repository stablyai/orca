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

// Quoting can add code units, and cutting quoted text can end a path such as /goal/x as the command
// /goal, so the request itself is cut until its quoted form fits the limit.
function quoteClampedFirstPrompt(firstPrompt: string, quote: (text: string) => string): string {
  let request = clampConversationNameFirstPrompt(firstPrompt)
  let quoted = quote(request)
  while (request && quoted.length > MAX_FIRST_PROMPT_LENGTH) {
    request = sliceAtCodeUnitLimit(
      request,
      request.length - (quoted.length - MAX_FIRST_PROMPT_LENGTH)
    )
    quoted = quote(request)
  }
  return quoted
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
  recipe: { commandInputTemplate?: string; customPrompt?: string },
  quoteFirstPrompt = (text: string): string => text
): string {
  const firstPrompt = quoteClampedFirstPrompt(context.firstPrompt, quoteFirstPrompt)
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
    const unwrapped = name
      .replace(/^(\*\*|__)(.*?)\1$/u, '$2')
      .replace(/^("|'|`)(.*?)\1$/u, '$2')
      .replace(/^\u201C(.*)\u201D$/u, '$1')
      .replace(/^\u2018(.*)\u2019$/u, '$1')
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
