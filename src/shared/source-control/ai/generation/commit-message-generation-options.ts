import {
  generationArgumentText,
  generationOptionTokens,
  type GenerationArgument
} from './generation-argument'
import { findOptionOccurrence } from '../../../cli/command-option-occurrence'
import {
  tokenizeCustomCommandTemplate,
  type CommandTemplateBackslash
} from './commit-message-prompt'

export function planAdditionalAgentArgs(
  agentArgs: string | null | undefined,
  backslash: CommandTemplateBackslash = 'escape'
): { ok: true; args: string[] } | { ok: false; error: string } {
  const trimmed = agentArgs?.trim()
  if (!trimmed) {
    return { ok: true, args: [] }
  }
  const tokenized = tokenizeCustomCommandTemplate(trimmed, backslash)
  if (!tokenized.ok) {
    return { ok: false, error: `CLI arguments are invalid: ${tokenized.error}` }
  }
  return { ok: true, args: tokenized.tokens }
}

export const KIMI_VALUE_OPTIONS = [
  '--prompt',
  '-p',
  '--model',
  '-m',
  '--output-format',
  '--skills-dir',
  '--agent',
  '--agent-file',
  '--add-dir'
]

export const MISTRAL_VIBE_VALUE_OPTIONS = [
  '--model',
  '--thinking',
  '--output',
  '--max-turns',
  '--max-price',
  '--max-tokens',
  '--time-limit',
  '--output-dir',
  '--prompt-file',
  '--system-prompt-file',
  '--agent',
  '--approval-policy',
  '--enabled-tools',
  '--disabled-tools',
  '--add-dir',
  '--session-id',
  '--workdir',
  '--agent-socket'
] as const

export function agentRecipeValueOptions(agentId: string): readonly string[] {
  if (agentId === 'kimi') {
    return KIMI_VALUE_OPTIONS
  }
  if (agentId === 'mistral-vibe') {
    return MISTRAL_VIBE_VALUE_OPTIONS
  }
  return []
}

export function findRecipeOption(
  tokens: readonly GenerationArgument[],
  aliases: readonly string[],
  valueOptions: readonly string[],
  startIndex = 0,
  stopAtTerminator = true
) {
  return findOptionOccurrence(
    generationOptionTokens(tokens),
    aliases,
    stopAtTerminator,
    valueOptions,
    startIndex,
    valueOptions.length ? 'required' : true
  )
}

export function compactRecipeOptions<T extends GenerationArgument>(
  tokens: T[],
  aliases: readonly string[],
  valueOptions: readonly string[] = [],
  keepFirst = false,
  takesValue: boolean | 'required' = valueOptions.length ? 'required' : true
): T[] {
  const result: T[] = []
  let cursor = 0
  let kept = false
  const optionTokens = generationOptionTokens(tokens)
  const findNext = (startIndex: number) =>
    findOptionOccurrence(optionTokens, aliases, true, valueOptions, startIndex, takesValue)
  let found = findNext(cursor)
  while (found) {
    const end = found.index + found.consumed
    const keepUntil = keepFirst && !kept ? end : found.index
    for (; cursor < keepUntil; cursor++) {
      result.push(tokens[cursor])
    }
    cursor = end
    kept = true
    found = findNext(cursor)
  }
  for (; cursor < tokens.length; cursor++) {
    result.push(tokens[cursor])
  }
  return result
}

export function insertAdditionalAgentArgs(args: {
  baseArgs: GenerationArgument[]
  agentArgs: GenerationArgument[]
  promptDelivery: 'argv' | 'stdin' | 'file'
  prompt?: GenerationArgument
  /** Built-in argv, whose `--` before the prompt ends options; a custom `--` may pass args through a wrapper. */
  builtIn?: boolean
}): GenerationArgument[] {
  if (!args.agentArgs.length) {
    return args.baseArgs
  }
  const promptPlaceholderIndex = args.baseArgs.lastIndexOf('{prompt}')
  if (promptPlaceholderIndex !== -1) {
    const merged = [...args.baseArgs]
    merged.splice(promptPlaceholderIndex, 0, ...args.agentArgs)
    return merged
  }
  if (
    args.promptDelivery === 'argv' &&
    args.prompt !== undefined &&
    generationArgumentText(args.prompt).length > 0 &&
    args.baseArgs.at(-1) === args.prompt
  ) {
    const insertAt = args.builtIn && args.baseArgs.at(-2) === '--' ? -2 : -1
    return [
      ...args.baseArgs.slice(0, insertAt),
      ...args.agentArgs,
      ...args.baseArgs.slice(insertAt)
    ]
  }
  return [...args.baseArgs, ...args.agentArgs]
}
