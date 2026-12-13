import {
  ANTIGRAVITY_EFFORT_FLAGS,
  ANTIGRAVITY_MODEL_FLAGS
} from '../../../agent-session/options/catalog-providers/agent-session-option-catalog-antigravity'

export { ANTIGRAVITY_EFFORT_FLAGS, ANTIGRAVITY_MODEL_FLAGS }

export const ANTIGRAVITY_VALUE_OPTIONS: readonly string[] = [
  '--settings',
  '-settings',
  ...ANTIGRAVITY_MODEL_FLAGS,
  ...ANTIGRAVITY_EFFORT_FLAGS,
  '--agent',
  '-agent',
  '--input-format',
  '-input-format',
  '--output-format',
  '-output-format',
  '--mode',
  '-mode',
  '--add-dir',
  '-add-dir',
  '--log-file',
  '-log-file',
  '--project',
  '-project',
  '--conversation',
  '-conversation',
  '-r',
  '--resume',
  '-resume',
  '--json-schema',
  '-json-schema',
  '--print-timeout',
  '-print-timeout',
  '-p',
  '--print',
  '-print',
  '--prompt',
  '-prompt',
  '-i',
  '--prompt-interactive',
  '-prompt-interactive'
]

const ANTIGRAVITY_VALUE_OPTION_SET = new Set(ANTIGRAVITY_VALUE_OPTIONS)
const ANTIGRAVITY_SHORT_VALUE_OPTION_SET = new Set(['-r', '-p', '-i'])
const ANTIGRAVITY_LONG_VALUE_OPTION_SET = new Set(
  ANTIGRAVITY_VALUE_OPTIONS.filter((flag) => !ANTIGRAVITY_SHORT_VALUE_OPTION_SET.has(flag))
)

const ANTIGRAVITY_TOOL_FREE_ALLOWED_VALUE_OPTIONS = [
  ...ANTIGRAVITY_MODEL_FLAGS,
  ...ANTIGRAVITY_EFFORT_FLAGS,
  '--log-file',
  '-log-file',
  '--print-timeout',
  '-print-timeout'
]

const ANTIGRAVITY_STRIPPED_BOOLEAN_FLAGS = [
  '--dangerously-skip-permissions',
  '-dangerously-skip-permissions'
]

const ANTIGRAVITY_TOOL_FREE_PREFIX_BOOLEAN_FLAGS = [
  ...ANTIGRAVITY_STRIPPED_BOOLEAN_FLAGS,
  '--remote-agent',
  '-remote-agent',
  '--remote-control',
  '-remote-control',
  '--continue',
  '-continue',
  '--new-project',
  '-new-project'
]

const ANTIGRAVITY_TOOL_FREE_PREFIX_SHORT_BOOLEANS = ['-c']

const ANTIGRAVITY_STRIPPED_VALUE_OPTIONS = [
  '--input-format',
  '-input-format',
  '--output-format',
  '-output-format',
  '--mode',
  '-mode'
]

const ANTIGRAVITY_TOOL_FREE_PREFIX_VALUE_OPTIONS = [
  ...ANTIGRAVITY_STRIPPED_VALUE_OPTIONS,
  '--add-dir',
  '-add-dir',
  '--settings',
  '-settings',
  '--conversation',
  '-conversation',
  '--resume',
  '-resume',
  '--agent',
  '-agent',
  '--project',
  '-project',
  '--print',
  '-print',
  '--prompt',
  '-prompt',
  '--prompt-interactive',
  '-prompt-interactive'
]

const ANTIGRAVITY_TOOL_FREE_PREFIX_SHORT_VALUES = ['-r', '-p', '-i']

function isAntigravityExecutable(token: string): boolean {
  const base = (token.split(/[\\/]/).pop() ?? '').toLowerCase()
  return base === 'agy' || base === 'agy.exe' || base === 'agy.cmd' || base === 'agy.bat'
}

function antigravityShortFlagStart(args: readonly string[], binary?: string): number {
  if (binary === undefined || isAntigravityExecutable(binary)) {
    return 0
  }
  let fallbackAgyIndex = -1
  for (let index = 0; index < args.length; index++) {
    if (!isAntigravityExecutable(args[index])) {
      continue
    }
    if (fallbackAgyIndex === -1) {
      fallbackAgyIndex = index
    }
    const prev = index > 0 ? args[index - 1] : undefined
    if (!prev || !prev.startsWith('-') || prev.includes('=') || prev === '--') {
      return index + 1
    }
  }
  if (fallbackAgyIndex !== -1) {
    return fallbackAgyIndex + 1
  }
  const terminator = args.indexOf('--')
  return terminator !== -1 ? terminator + 1 : args.length
}

function isSandboxOverrideFlag(token: string): boolean {
  return token.startsWith('--sandbox=') || token.startsWith('-sandbox=')
}

function filterAntigravityToolFreeRecipeArgs(args: string[]): string[] {
  const result: string[] = []
  for (let index = 0; index < args.length; index++) {
    const token = args[index]
    if (token === '--') {
      break
    }
    if (ANTIGRAVITY_TOOL_FREE_ALLOWED_VALUE_OPTIONS.includes(token)) {
      const next = args[index + 1]
      if (next !== undefined && !next.startsWith('-')) {
        result.push(token, next)
        index += 1
      }
      continue
    }
    if (ANTIGRAVITY_TOOL_FREE_ALLOWED_VALUE_OPTIONS.some((flag) => token.startsWith(`${flag}=`))) {
      result.push(token)
      continue
    }
    if (ANTIGRAVITY_VALUE_OPTION_SET.has(token) && index + 1 < args.length) {
      index += 1
    }
  }
  return result
}

export function stripAntigravityPolicyArgs(
  args: string[],
  toolFree: boolean,
  isPrefix: boolean,
  binary?: string
): string[] {
  if (toolFree && !isPrefix) {
    return filterAntigravityToolFreeRecipeArgs(args)
  }
  const shortFlagStart = isPrefix ? antigravityShortFlagStart(args, binary) : 0
  const strippedBooleans = toolFree
    ? ANTIGRAVITY_TOOL_FREE_PREFIX_BOOLEAN_FLAGS
    : ANTIGRAVITY_STRIPPED_BOOLEAN_FLAGS
  const strippedValues = toolFree
    ? ANTIGRAVITY_TOOL_FREE_PREFIX_VALUE_OPTIONS
    : ANTIGRAVITY_STRIPPED_VALUE_OPTIONS
  const result: string[] = []
  for (let index = 0; index < args.length; index++) {
    const token = args[index]
    const inAgyShortScope = index >= shortFlagStart
    if (token === '--') {
      if (isPrefix && !inAgyShortScope && index < args.length - 1) {
        result.push(token)
        continue
      }
      // Stream-json runs take no positional operands; drop `--` so session `--settings` stays a flag.
      break
    }
    if (
      isSandboxOverrideFlag(token) ||
      strippedBooleans.some((flag) => token === flag || token.startsWith(`${flag}=`)) ||
      (toolFree &&
        inAgyShortScope &&
        ANTIGRAVITY_TOOL_FREE_PREFIX_SHORT_BOOLEANS.some(
          (flag) => token === flag || token.startsWith(`${flag}=`)
        ))
    ) {
      continue
    }
    if (
      strippedValues.includes(token) ||
      (toolFree && inAgyShortScope && ANTIGRAVITY_TOOL_FREE_PREFIX_SHORT_VALUES.includes(token))
    ) {
      index += 1
      continue
    }
    if (
      strippedValues.some((flag) => token.startsWith(`${flag}=`)) ||
      (toolFree &&
        inAgyShortScope &&
        ANTIGRAVITY_TOOL_FREE_PREFIX_SHORT_VALUES.some((flag) => token.startsWith(`${flag}=`)))
    ) {
      continue
    }
    if (
      ANTIGRAVITY_LONG_VALUE_OPTION_SET.has(token) ||
      (inAgyShortScope && ANTIGRAVITY_SHORT_VALUE_OPTION_SET.has(token))
    ) {
      const next = args[index + 1]
      if (next !== undefined && !next.startsWith('-')) {
        result.push(token, next)
        index += 1
      }
      continue
    }
    result.push(token)
  }
  return result
}
