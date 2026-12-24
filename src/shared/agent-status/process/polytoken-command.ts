// Global paths can themselves be named after a subcommand.
export function polytokenSubcommandIndex(tokens: readonly string[], executable = 0): number {
  let i = executable + 1
  while (i < tokens.length) {
    const token = tokens[i]
    if (token === '--config-dir' || token === '--working-dir') {
      i += 2
    } else if (token.startsWith('--config-dir=') || token.startsWith('--working-dir=')) {
      i++
    } else {
      break
    }
  }
  return i
}

export function isPolytokenHeadlessCommand(tokens: readonly string[]): boolean {
  const index = polytokenSubcommandIndex(tokens)
  const command = tokens[index]
  if (!command) {
    return false
  }
  if (command === 'attach') {
    return false
  }
  return (command !== 'new' && command !== 'continue') || tokens.includes('--no-attach', index + 1)
}
