import { PROMPT_SUGGESTION_PROMPT_OPENING } from '../../../text-generation/text-task-prompt-openings'
import { sliceAtCodeUnitLimit } from '../../../text/surrogate-safe-text-slice'
import { renderSourceControlActionCommandTemplate } from '../recipes/source-control-ai-actions'
import type { SourceControlAiModelChoice } from '../settings/source-control-ai-settings-types'
import { cleanGeneratedCommitMessage } from './commit-message-agent-output'

export type PromptSuggestionContext = {
  lastUserPrompt: string
  lastAssistantMessage: string
}

export function hasPromptSuggestionModelOverride(
  choice: SourceControlAiModelChoice | undefined
): boolean {
  if (!choice) {
    return false
  }
  return (
    Object.keys(choice.selectedModelByAgent ?? {}).length > 0 ||
    Object.values(choice.selectedModelByAgentByHost ?? {}).some(
      (models) => Object.keys(models ?? {}).length > 0
    ) ||
    Object.keys(choice.selectedThinkingByModel ?? {}).length > 0
  )
}

const MAX_TURN_CONTEXT_LENGTH = 2000
const MAX_SUGGESTION_LENGTH = 160

const REJECTED_SUGGESTION_TOKENS = new Set([
  'none',
  'no_suggestion',
  'no suggestion',
  'n/a',
  'null'
])

export const PROMPT_SUGGESTION_TASK_INSTRUCTION =
  'This is a prompt-suggestion task. Do not edit files, run commands, use tools, or execute the suggested prompt.'

export function promptSuggestionTaskPrompt(prompt: string): string {
  return prompt.trimEnd().endsWith(PROMPT_SUGGESTION_TASK_INSTRUCTION)
    ? prompt
    : `${prompt}\n\n${PROMPT_SUGGESTION_TASK_INSTRUCTION}`
}

export function clampPromptSuggestionContext(
  context: PromptSuggestionContext
): PromptSuggestionContext {
  return {
    lastUserPrompt: sliceAtCodeUnitLimit(context.lastUserPrompt.trim(), MAX_TURN_CONTEXT_LENGTH),
    lastAssistantMessage: sliceAtCodeUnitLimit(
      context.lastAssistantMessage.trim(),
      MAX_TURN_CONTEXT_LENGTH
    )
  }
}

export function buildPromptSuggestionPrompt(
  context: PromptSuggestionContext,
  customPrompt = ''
): string {
  const clamped = clampPromptSuggestionContext(context)
  const basePrompt = `${PROMPT_SUGGESTION_PROMPT_OPENING}
Write ONE concise follow-up user prompt (under 14 words) in the user's language, from the user's first-person perspective.
Output only the prompt text itself, on one line, with no quotes, prefix labels, markdown, or explanation.
If there is no sensible follow-up, output NONE.

User's last message:
${clamped.lastUserPrompt}

Assistant's reply:
${clamped.lastAssistantMessage}`
  const extra = customPrompt.trim()
  return promptSuggestionTaskPrompt(
    extra ? `${basePrompt}\n\nAdditional instructions:\n${extra}` : basePrompt
  )
}

export function renderPromptSuggestionPrompt(
  context: PromptSuggestionContext,
  recipe: { commandInputTemplate?: string; customPrompt?: string }
): string {
  const clamped = clampPromptSuggestionContext(context)
  const basePrompt = buildPromptSuggestionPrompt(clamped, recipe.customPrompt ?? '')
  return recipe.commandInputTemplate !== undefined
    ? promptSuggestionTaskPrompt(
        renderSourceControlActionCommandTemplate(recipe.commandInputTemplate, {
          basePrompt,
          lastUserPrompt: clamped.lastUserPrompt,
          lastAssistantMessage: clamped.lastAssistantMessage
        })
      )
    : basePrompt
}

export function sanitizeGeneratedPromptSuggestion(raw: string): string | null {
  const cleaned = cleanGeneratedCommitMessage(raw)
  if (!cleaned || cleaned.startsWith('<think>') || cleaned.startsWith('◁think▷')) {
    return null
  }
  const firstLine = cleaned.split(/\r?\n/u).find((line) => line.trim().length > 0)
  if (!firstLine) {
    return null
  }
  let text = firstLine.trim()
  for (;;) {
    const unwrapped = text
      .replace(/^[-*]\s+/u, '')
      .replace(/^(?:suggestion|next prompt|suggested prompt|follow-up)\s*:\s*/iu, '')
      .replace(/^("|'|`)(.*)\1$/u, '$2')
      .replace(/^\u201C(.*)\u201D$/u, '$1')
      .replace(/^\u2018(.*)\u2019$/u, '$1')
      .trim()
    if (unwrapped === text) {
      break
    }
    text = unwrapped
  }
  text = text.replace(/\s+/gu, ' ').trim()
  if (
    !text ||
    /^(?:<think>|◁think▷)/iu.test(text) ||
    REJECTED_SUGGESTION_TOKENS.has(text.toLowerCase())
  ) {
    return null
  }
  return sliceAtCodeUnitLimit(text, MAX_SUGGESTION_LENGTH).trim() || null
}
