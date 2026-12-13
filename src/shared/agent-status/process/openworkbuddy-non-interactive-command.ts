const VALUE_OPTIONS = new Set([
  '-C',
  '--workspace',
  '-m',
  '--model',
  '--project',
  '--mode',
  '--perm',
  '--session',
  '--profile',
  '--max-steps',
  '--append-system',
  '--allow'
])

// A positional task, including one after a resume ID, runs once and exits.
export function isOpenWorkBuddyNonInteractiveCommand(tokens: readonly string[]): boolean {
  const words: string[] = []
  for (let i = 1; i < tokens.length; i++) {
    const token = tokens[i]!
    if (token === '--') {
      if (i + 1 < tokens.length) {
        return true
      }
      break
    }
    if (VALUE_OPTIONS.has(token)) {
      i++
    } else if (/^(?:--(?:help|version|list|json|file)|-[fhV])(?:=|$)/.test(token)) {
      return true
    } else if (!token.startsWith('-')) {
      words.push(token)
    }
  }
  if (words[0] === 'resume') {
    return words.length > 2 || (words.length === 2 && !/^(?:cli_|s_)/.test(words[1]!))
  }
  return words.length > 0
}
