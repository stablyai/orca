import {
  generationArgumentText,
  generationOptionTokens,
  type GenerationArgument
} from './generation-argument'
import { findOptionOccurrence } from '../../../cli/command-option-occurrence'
import {
  getTuiAgentDetectCommands,
  TUI_AGENT_CONFIG
} from '../../../agent-launch/catalog/tui-agent-config'
import { isAgentExecutableToken } from '../../../agent-launch/startup/agent-executable-args'
import { compactRecipeOptions } from './commit-message-generation-options'

const CODEX_CONFIG_SCAN_VALUE_OPTIONS = [
  '--model',
  '-m',
  '-s',
  '--sandbox',
  '-p',
  '--profile',
  '--profile-v2',
  '-C',
  '--cd',
  '--enable',
  '--disable',
  '--local-provider'
]

const CODEX_DETECT_COMMANDS = getTuiAgentDetectCommands(TUI_AGENT_CONFIG.codex)

function isCodexExecutableToken(token: string): boolean {
  if (isAgentExecutableToken(token, CODEX_DETECT_COMMANDS)) {
    return true
  }
  const base = (token.split(/[\\/]/).pop() ?? '').toLowerCase()
  const withoutVersion = base.replace(/@[^@]+$/, '')
  return withoutVersion !== base && isAgentExecutableToken(withoutVersion, CODEX_DETECT_COMMANDS)
}

/** Where Codex's own options begin in command-override prefix args, skipping launcher flags and `--`. */
function codexPrefixArgsStart(tokens: readonly string[], binary?: string): number {
  if (binary !== undefined && isCodexExecutableToken(binary)) {
    return 0
  }
  let fallbackIndex = -1
  for (let index = 0; index < tokens.length; index += 1) {
    if (!isCodexExecutableToken(tokens[index])) {
      continue
    }
    const prev = index > 0 ? tokens[index - 1] : undefined
    if (prev && CODEX_CONFIG_SCAN_VALUE_OPTIONS.includes(prev)) {
      continue
    }
    if (fallbackIndex === -1) {
      fallbackIndex = index
    }
    if (!prev || !prev.startsWith('-') || prev.includes('=') || prev === '--') {
      return index + 1
    }
  }
  if (fallbackIndex !== -1) {
    return fallbackIndex + 1
  }
  const terminator = findOptionOccurrence(
    tokens,
    ['--'],
    false,
    CODEX_CONFIG_SCAN_VALUE_OPTIONS,
    0,
    false
  )
  if (terminator && terminator.index + 2 < tokens.length) {
    const after = tokens[terminator.index + 1]
    if (!after.startsWith('-')) {
      return terminator.index + 2
    }
  }
  return 0
}

export function findCodexConfigKeyOccurrence(
  args: readonly GenerationArgument[] | undefined,
  key: string,
  options?: { isPrefix?: boolean; binary?: string }
): { index: number; consumed: number } | null {
  if (!args?.length) {
    return null
  }
  const tokens = generationOptionTokens(args)
  let cursor = options?.isPrefix ? codexPrefixArgsStart(tokens, options.binary) : 0
  let match = findOptionOccurrence(
    tokens,
    ['-c', '--config'],
    true,
    CODEX_CONFIG_SCAN_VALUE_OPTIONS,
    cursor
  )
  while (match) {
    const separator = match.value?.indexOf('=') ?? -1
    if (separator > 0 && match.value?.slice(0, separator).trim() === key) {
      return { index: match.index, consumed: match.consumed }
    }
    cursor = match.index + match.consumed
    match = findOptionOccurrence(
      tokens,
      ['-c', '--config'],
      true,
      CODEX_CONFIG_SCAN_VALUE_OPTIONS,
      cursor
    )
  }
  return null
}

function codexRecipeConfigArgs(args: string[]): string[] {
  const valueOptions = [
    '-c',
    '--config',
    '-p',
    '--profile',
    '--profile-v2',
    '-C',
    '--cd',
    '--enable',
    '--disable',
    '--local-provider'
  ]
  const result: string[] = []
  for (let index = 0; index < args.length; index++) {
    const option = findOptionOccurrence(args, valueOptions, true, [], index)
    if (!option) {
      break
    }
    result.push(...args.slice(option.index, option.index + option.consumed))
    index = option.index + option.consumed - 1
  }
  return result
}

export function codexGenerationPlanOptions(args: {
  prefixArgs: readonly GenerationArgument[]
  generatedArgs: readonly GenerationArgument[]
  recipeArgs: readonly GenerationArgument[]
}): {
  policyProbeArgs: string[]
  generatedEffortArgSpan?: { index: number; consumed: number }
} {
  const generatedEffort = findCodexConfigKeyOccurrence(args.generatedArgs, 'model_reasoning_effort')
  return {
    policyProbeArgs: [
      ...compactRecipeOptions(args.prefixArgs.map(generationArgumentText), ['--model', '-m']),
      ...codexRecipeConfigArgs(args.recipeArgs.map(generationArgumentText))
    ],
    ...(generatedEffort
      ? {
          generatedEffortArgSpan: {
            index: args.prefixArgs.length + generatedEffort.index,
            consumed: generatedEffort.consumed
          }
        }
      : {})
  }
}
