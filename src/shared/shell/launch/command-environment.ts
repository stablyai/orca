import { getCommandTokenPathBasename } from '../command-resolution/command-token-scanner'
import { processEnvWithoutAgentSession } from '../../agent-launch/startup/parent-agent-session-env'

/** env options that take the next word as their value. */
export const ENV_VALUE_FLAGS: ReadonlySet<string> = new Set([
  '-u',
  '--unset',
  '-C',
  '--chdir',
  '-P'
])

/** Leading assignments are data, never shell expressions. */
export function extractLeadingEnvAssignments(tokens: string[]): {
  env?: Record<string, string>
  rest: string[]
} {
  const assignments = new Map<string, string>()
  let index = 0
  for (const token of tokens) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*=/.test(token)) {
      break
    }
    const equals = token.indexOf('=')
    const name = token.slice(0, equals)
    // Preserve last-assignment order when Windows folds differently cased names.
    assignments.delete(name)
    assignments.set(name, token.slice(equals + 1))
    index++
  }
  return {
    ...(assignments.size ? { env: Object.fromEntries(assignments) } : {}),
    rest: tokens.slice(index)
  }
}

const ENV_EMPTY_FLAGS = new Set(['-i', '--ignore-environment', '-'])

function envCommandPosition(tokens: readonly string[], offset: number): number {
  let index = offset
  while (index < tokens.length) {
    const token = tokens[index]
    if (token === '--') {
      index += 1
      break
    }
    if (ENV_EMPTY_FLAGS.has(token)) {
      index += 1
    } else if (ENV_VALUE_FLAGS.has(token)) {
      index += 2
    } else if (/^(?:-[uCP].+|--(?:unset|chdir)=)/.test(token)) {
      index += 1
    } else if (token.startsWith('-')) {
      // Split-string options need another parse before their executable is known.
      return tokens.length
    } else {
      break
    }
  }
  return tokens.length - extractLeadingEnvAssignments(tokens.slice(index)).rest.length
}

export function envProgramIndex(tokens: readonly string[]): number {
  let index = tokens.length - extractLeadingEnvAssignments(tokens.slice()).rest.length
  if (getCommandTokenPathBasename(tokens[index] ?? '') === 'env') {
    index = envCommandPosition(tokens, index + 1)
  }
  return index
}

export function mergeCommandEnvironment(
  base: Record<string, string | undefined> | undefined,
  overrides: Record<string, string> | undefined,
  platform: NodeJS.Platform
): Record<string, string | undefined> | undefined {
  if (!overrides) {
    return base
  }
  const entries = [
    ...Object.entries(base ?? processEnvWithoutAgentSession()),
    ...Object.entries(overrides)
  ]
  // Windows keys share one spelling so guards cannot retain differently cased aliases.
  return Object.fromEntries(
    platform === 'win32' ? entries.map(([key, value]) => [key.toUpperCase(), value]) : entries
  )
}
