import { isPrintModeHeadlessOneShotCommand, optionName } from './print-mode-headless-command'

// Why: `--` ends option parsing and `--prompt-interactive` carries flattened prompt text in ps, so later flags are prompt text.
function isPromptBoundary(token: string): boolean {
  return token === '--' || optionName(token) === '--prompt-interactive'
}

export function isQoderHeadlessCommand(tokens: readonly string[]): boolean {
  const boundary = tokens.findIndex((token, index) => index > 0 && isPromptBoundary(token))
  const optionTokens = boundary === -1 ? tokens : tokens.slice(0, boundary)
  if (isPrintModeHeadlessOneShotCommand(optionTokens) || isQoderQuery(optionTokens)) {
    return true
  }
  for (let index = 1; index < optionTokens.length; index += 1) {
    const token = optionTokens[index]
    const name = optionName(token)
    const value = token.includes('=')
      ? token.slice(token.indexOf('=') + 1)
      : optionTokens[index + 1]
    if (name === '-o' && (value === 'json' || value === 'stream-json')) {
      return true
    }
    if (name === '--input-format' && value === 'stream-json') {
      return true
    }
    if (
      name === '--remote-control' ||
      name === '--remote' ||
      name === '--list-sessions' ||
      name === '--delete-session' ||
      name === '--acp'
    ) {
      return true
    }
  }
  return false
}

// Only skip known launch options. A later "status" or "--list-models" can be part of a flattened prompt.
function isQoderQuery(tokens: readonly string[]): boolean {
  for (let index = 1; index < tokens.length; index += 1) {
    const token = tokens[index]
    if (token === '--list-models') {
      return true
    }
    if (token === 'status') {
      const next = tokens[index + 1]
      return next === undefined || ['-o', '--output'].includes(optionName(next))
    }
    if (token === '-d' || token === '--debug') {
      continue
    }
    if (!['-w', '--cwd', '--config-dir', '-m', '--model'].includes(optionName(token))) {
      return false
    }
    if (!token.includes('=')) {
      index += 1
    }
  }
  return false
}
