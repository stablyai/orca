import { findInterpreterEntrypointToken } from './agent-command-line-entrypoint'

const valueOptions = new Set(['-C', '--model', '--effort', '--permission-mode', '--resume'])

export function isDoubaoNonInteractiveCommand(tokens: readonly string[]): boolean {
  const entrypoint = /(?:^|[\\/])node(?:\.exe)?$/i.test(tokens[0])
    ? findInterpreterEntrypointToken(tokens, 'node')
    : null
  const start = entrypoint ? tokens.indexOf(entrypoint, 1) + 1 : 1
  for (let index = start; index < tokens.length; index += 1) {
    const token = tokens[index]
    if (
      token === '-c' ||
      token === '--continue' ||
      token === '--dangerously-bypass-approvals-and-sandbox'
    ) {
      continue
    }
    const equals = token.indexOf('=')
    const separateValue = equals === -1
    const option = separateValue ? token : token.slice(0, equals)
    if (!valueOptions.has(option)) {
      return true
    }
    const value = separateValue ? tokens[index + 1] : token.slice(equals + 1)
    if (option === '--resume' && separateValue && (value === undefined || value.startsWith('-'))) {
      continue
    }
    if (!value?.trim() || value.startsWith('-')) {
      return true
    }
    if (separateValue) {
      index += 1
    }
  }
  return false
}
