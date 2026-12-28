import { getCommandTokenPathBasename } from './command-token-scanner'
import { ENV_VALUE_FLAGS, extractLeadingEnvAssignments } from '../launch/command-environment'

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
      if (!tokens[index + 1]) {
        return tokens.length
      }
      index += 2
    } else if (/^(?:-[uCP].+|--(?:unset|chdir)=.+)/.test(token)) {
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
