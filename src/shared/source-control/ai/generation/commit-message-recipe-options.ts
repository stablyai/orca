import { generationOptionTokens, type GenerationArgument } from './generation-argument'
import { findOptionOccurrence } from '../../../cli/command-option-occurrence'
import { isTuiAgent } from '../../../agent-launch/catalog/tui-agent-config'
import { withoutBlockedFullAccessWords } from '../../../agent-launch/permissions/agent-full-access-args'
import { stripAntigravityPolicyArgs } from './antigravity-recipe-options'
import {
  MISTRAL_VIBE_VALUE_OPTIONS,
  compactRecipeOptions,
  findRecipeOption
} from './commit-message-generation-options'

const MISTRAL_VIBE_REQUIRED_POLICY_FLAGS = [
  '--approval-policy',
  '--agent',
  '--enabled-tools',
  '--disabled-tools',
  '--output',
  '--prompt-file',
  '--agent-socket',
  '--max-turns'
] as const

const MISTRAL_VIBE_OPTIONAL_POLICY_FLAGS = ['-p', '--prompt', '--resume', '--worktree'] as const

const MISTRAL_VIBE_BOOLEAN_POLICY_FLAGS = [
  '--auto-approve',
  '--yolo',
  '--smart-approve',
  '--trust',
  '-c',
  '--continue',
  '--setup',
  '--check-upgrade'
] as const

function isMistralVibeExecutable(token: string): boolean {
  const base = (token.split(/[\\/]/).pop() ?? '').toLowerCase()
  return (
    base === 'vibe' ||
    base === 'vibe.exe' ||
    base === 'vibe.cmd' ||
    base === 'vibe.bat' ||
    base === 'vibe.ps1'
  )
}

function mistralVibeArgStart(args: readonly string[], binary?: string): number {
  if (binary === undefined || isMistralVibeExecutable(binary)) {
    return 0
  }
  let fallbackVibeIndex = -1
  for (let index = 0; index < args.length; index++) {
    if (!isMistralVibeExecutable(args[index])) {
      continue
    }
    if (fallbackVibeIndex === -1) {
      fallbackVibeIndex = index
    }
    const prev = index > 0 ? args[index - 1] : undefined
    if (!prev || !prev.startsWith('-') || prev.includes('=') || prev === '--') {
      return index + 1
    }
  }
  return fallbackVibeIndex !== -1 ? fallbackVibeIndex + 1 : args.length
}

export function taskPolicyRecipeArgs(
  agent: string,
  typed: string[],
  options: { toolFree?: boolean; isPrefix?: boolean; binary?: string } = {}
): string[] {
  const args = isTuiAgent(agent)
    ? withoutBlockedFullAccessWords(agent, typed, options.isPrefix ? options.binary : undefined)
    : typed
  if (agent === 'antigravity') {
    return stripAntigravityPolicyArgs(
      args,
      options.toolFree === true,
      options.isPrefix === true,
      options.binary
    )
  }
  if (agent === 'jcode') {
    return compactRecipeOptions(args, ['--tool-profile', '--tools'])
  }
  if (agent === 'mistral-vibe') {
    const vibeArgStart = options.isPrefix ? mistralVibeArgStart(args, options.binary) : 0
    const launcherArgs = args.slice(0, vibeArgStart)
    const vibeArgs = args.slice(vibeArgStart)
    if (vibeArgs.length === 0) {
      return args
    }
    const withoutRequired = compactRecipeOptions(
      vibeArgs,
      MISTRAL_VIBE_REQUIRED_POLICY_FLAGS,
      MISTRAL_VIBE_VALUE_OPTIONS,
      false,
      'required'
    )
    const withoutOptional = compactRecipeOptions(
      withoutRequired,
      MISTRAL_VIBE_OPTIONAL_POLICY_FLAGS,
      MISTRAL_VIBE_VALUE_OPTIONS,
      false,
      true
    )
    const filteredVibeArgs = compactRecipeOptions(
      withoutOptional,
      MISTRAL_VIBE_BOOLEAN_POLICY_FLAGS,
      MISTRAL_VIBE_VALUE_OPTIONS,
      false,
      false
    )
    return [...launcherArgs, ...filteredVibeArgs]
  }
  if (agent === 'codex') {
    const result = compactRecipeOptions(args, ['--sandbox', '-s']).filter(
      (token) =>
        !['--dangerously-bypass-approvals-and-sandbox', '--yolo', '--full-auto'].includes(token)
    )
    let option = findOptionOccurrence(result, ['--enable'], true)
    while (option) {
      const next = option.index + option.consumed
      if (option.value === 'apps' || option.value === 'plugins') {
        result.splice(option.index, option.consumed)
        option = findOptionOccurrence(result, ['--enable'], true, [], option.index)
      } else {
        option = findOptionOccurrence(result, ['--enable'], true, [], next)
      }
    }
    return result
  }
  if (agent !== 'copilot') {
    return args
  }
  const result: string[] = []
  for (let index = 0; index < args.length; index++) {
    const token = args[index]
    if (token === '--') {
      return [...result, ...args.slice(index)]
    }
    if (token.startsWith('--available-tools=')) {
      continue
    }
    if (token === '--available-tools') {
      while (args[index + 1] !== undefined && !args[index + 1].startsWith('-')) {
        index++
      }
    } else {
      result.push(token)
    }
  }
  return result
}

export function codexRecipeConfigArgs(args: string[]): string[] {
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

function applyRecipeOptionOverride<T extends GenerationArgument>(args: {
  generatedArgs: T[]
  recipeArgs: T[]
  aliases: readonly string[]
  valueOptions: readonly string[]
}): { generatedArgs: T[]; recipeArgs: T[] } {
  const recipeOption = findRecipeOption(args.recipeArgs, args.aliases, args.valueOptions)
  const generatedOption = findRecipeOption(
    args.generatedArgs,
    args.aliases,
    args.valueOptions,
    0,
    false
  )
  if (!recipeOption || !generatedOption) {
    return { generatedArgs: args.generatedArgs, recipeArgs: args.recipeArgs }
  }

  const overrideTokens = args.recipeArgs.slice(
    recipeOption.index,
    recipeOption.index + recipeOption.consumed
  )
  return {
    generatedArgs: [
      ...args.generatedArgs.slice(0, generatedOption.index),
      ...overrideTokens,
      ...args.generatedArgs.slice(generatedOption.index + generatedOption.consumed)
    ],
    recipeArgs: [
      ...args.recipeArgs.slice(0, recipeOption.index),
      ...args.recipeArgs.slice(recipeOption.index + recipeOption.consumed)
    ]
  }
}

/** User recipe args outrank override prefixes, which outrank generated singleton values. */
export function applySingletonOptionOverrides<T extends GenerationArgument>(args: {
  generatedArgs: T[]
  prefixArgs: T[]
  recipeArgs: T[]
  singletonOptions: readonly (readonly string[])[]
  valueOptions: readonly string[]
}): {
  generatedArgs: T[]
  prefixArgs: T[]
  recipeArgs: T[]
  nativePrefixArgs: T[]
  nativePrefixOptions: T[]
} {
  let generatedArgs = args.generatedArgs
  let prefixArgs = args.prefixArgs
  let recipeArgs = args.recipeArgs
  const claimed: (readonly string[])[] = []

  for (const aliases of args.singletonOptions) {
    recipeArgs = compactRecipeOptions(recipeArgs, aliases, args.valueOptions, true)
    prefixArgs = compactRecipeOptions(prefixArgs, aliases, args.valueOptions, true)
    const recipeOption = findRecipeOption(recipeArgs, aliases, args.valueOptions)
    const prefixOption = findRecipeOption(prefixArgs, aliases, args.valueOptions)
    const prefixHasTerminator =
      findOptionOccurrence(
        generationOptionTokens(prefixArgs),
        ['--'],
        false,
        args.valueOptions,
        0,
        false
      ) !== null
    if (recipeOption && !prefixHasTerminator) {
      prefixArgs = compactRecipeOptions(prefixArgs, aliases, args.valueOptions)
    } else if (prefixOption && !prefixHasTerminator) {
      claimed.push(aliases)
      const generatedOption = findRecipeOption(generatedArgs, aliases, args.valueOptions, 0, false)
      if (generatedOption) {
        generatedArgs = [
          ...generatedArgs.slice(0, generatedOption.index),
          ...generatedArgs.slice(generatedOption.index + generatedOption.consumed)
        ]
      }
      continue
    }
    const withRecipe = applyRecipeOptionOverride({
      generatedArgs,
      recipeArgs,
      aliases,
      valueOptions: args.valueOptions
    })
    generatedArgs = withRecipe.generatedArgs
    recipeArgs = withRecipe.recipeArgs
  }

  // Claims refer to the compacted prefix, after precedence has selected the effective inputs.
  const spans = claimed.map((aliases) => findRecipeOption(prefixArgs, aliases, args.valueOptions)!)
  const nativePrefixOptions = spans.flatMap((option) =>
    prefixArgs.slice(option.index, option.index + option.consumed)
  )
  const nativePrefixArgs = [...prefixArgs]
  for (const option of spans.sort((left, right) => right.index - left.index)) {
    nativePrefixArgs.splice(option.index, option.consumed)
  }
  return { generatedArgs, prefixArgs, recipeArgs, nativePrefixArgs, nativePrefixOptions }
}
