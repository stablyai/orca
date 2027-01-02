import { isPrintModeHeadlessOneShotCommand, optionName } from './print-mode-headless-command'

// ps flattens the interactive prompt, so later flags may be words in the prompt.
function isPromptBoundary(token: string): boolean {
  const name = optionName(token)
  return token === '--' || name === '-i' || name === '--prompt-interactive'
}

export function isQoderHeadlessCommand(tokens: readonly string[]): boolean {
  const boundary = tokens.findIndex((token, index) => index > 0 && isPromptBoundary(token))
  const optionTokens = boundary === -1 ? tokens : tokens.slice(0, boundary)
  // Queries print and exit; "status" followed by another word is a prompt.
  const query = tokens[2] === undefined || tokens[2].startsWith('-') ? tokens[1] : undefined
  if (
    query === 'status' ||
    query === '--list-models' ||
    isPrintModeHeadlessOneShotCommand(optionTokens)
  ) {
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
