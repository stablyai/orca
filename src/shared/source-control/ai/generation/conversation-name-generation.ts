import { normalizeAgentSessionConversationName } from '../../../agent-session/conversation-naming/agent-session-conversation-name'
import { createRawMarkdownCodeSpanScanner } from '../../../markdown/markdown-code-span-runs'
import { cleanGeneratedCommitMessage } from './commit-message-agent-output'
import { sliceAtCodeUnitLimit } from '../../../text/surrogate-safe-text-slice'
import { renderSourceControlActionCommandTemplate } from '../recipes/source-control-ai-actions'
import { CONVERSATION_NAME_PROMPT_OPENING } from '../../../text-generation/text-task-prompt-openings'

import { limitTitleMessage } from './thread-title-context'

export type ConversationNameContext = {
  firstPrompt: string
  /** Multi-message conversation transcript formatted by formatThreadTitleContext. */
  threadContext?: string
  /** Current thread title when refreshing or regenerating from the conversation. */
  previousTitle?: string
  /** Workspace/project name shown beside the title so the model omits it. */
  projectTitle?: string
}

const MAX_FIRST_PROMPT_LENGTH = 4000
const MAX_GENERATED_NAME_LENGTH = 48
const MAX_TITLE_MARKUP_LENGTH = 4096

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

function avoidRule(projectTitle: string | undefined): string {
  const name = projectTitle?.trim()
  return name
    ? `- Never include the project name (${JSON.stringify(name)}); avoid quotes, labels, filler, and trailing punctuation.`
    : '- Avoid project names visible in the UI, quotes, labels, filler, and trailing punctuation.'
}

function titleStyleRules(hasInstructions: boolean): string {
  if (hasInstructions) {
    return "- Follow the user's additional instructions at the end of this prompt."
  }
  return `- Write a short, specific sidebar title in the user's language, in sentence case. Aim for 24 chars and 2-4 words (max ${MAX_GENERATED_NAME_LENGTH} chars).
- Keep distinguishing details (affected platform, exact code name, or both sides of a comparison). Never clip a word or use ellipses.`
}

function initialConversationNamePrompt(
  firstPrompt: string,
  projectTitle: string | undefined,
  hasInstructions: boolean
): string {
  return `${CONVERSATION_NAME_PROMPT_OPENING}
Output only a thread title, with no heading, quotes, or explanation.
Title the durable subject and outcome; ignore incidental workflow instructions, tools, or deliverables.
${titleStyleRules(hasInstructions)}
- Do not claim the work is complete or copy-truncate the message.
${avoidRule(projectTitle)}

User message:
${limitTitleMessage(firstPrompt, MAX_FIRST_PROMPT_LENGTH)}`
}

function regenerateConversationNamePrompt(
  threadContext: string,
  previousTitle: string | undefined,
  projectTitle: string | undefined,
  hasInstructions: boolean
): string {
  return `${CONVERSATION_NAME_PROMPT_OPENING}
Regenerate the title for this thread. ${previousTitle ? `The previous title was ${JSON.stringify(previousTitle)}.` : ''}
Output only the title, with no heading, quotes, or explanation.
1. Read all USER messages first to find the durable subject; if the user switched goals, follow the new goal.
2. Use ASSISTANT messages only to resolve vague references or unnamed code.${previousTitle ? '\n3. Keep the previous title if it still covers the thread; replace it if generic, outdated, or artifact-based.' : ''}
${titleStyleRules(hasInstructions)}
- Do not claim the work is complete or copy-truncate a message.
${avoidRule(projectTitle)}

Thread contents:
${threadContext}`
}

export function buildConversationNamePrompt(
  context: ConversationNameContext,
  customPrompt = ''
): string {
  const extra = customPrompt.trim()
  const hasInstructions = extra.length > 0
  const threadContext = context.threadContext?.trim()
  const previousTitle = context.previousTitle?.trim()
  const basePrompt = threadContext
    ? regenerateConversationNamePrompt(
        threadContext,
        previousTitle,
        context.projectTitle,
        hasInstructions
      )
    : initialConversationNamePrompt(
        clampConversationNameFirstPrompt(context.firstPrompt),
        context.projectTitle,
        hasInstructions
      )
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
        basePrompt: buildConversationNamePrompt(
          { ...context, firstPrompt },
          recipe.customPrompt ?? ''
        ),
        firstPrompt
      })
    : buildConversationNamePrompt({ ...context, firstPrompt }, recipe.customPrompt ?? '')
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
  const clipped = sliceAtCodeUnitLimit(name, MAX_GENERATED_NAME_LENGTH)
  const boundary = clipped.lastIndexOf(' ')
  return boundary >= Math.floor(MAX_GENERATED_NAME_LENGTH / 2)
    ? clipped.slice(0, boundary)
    : clipped
}
