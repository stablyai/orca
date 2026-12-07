function matchesPackedShortFlag(token: string, alias: string): boolean {
  // Only single-character short flags pack values directly (-mfoo); multi-letter Go flags (-mode, -model) never do.
  return (
    alias.length === 2 &&
    alias.startsWith('-') &&
    !alias.startsWith('--') &&
    token.startsWith(alias) &&
    token.length > alias.length
  )
}

function matchOptionAlias(
  token: string,
  aliases: readonly string[],
  allowPackedShortFlag: boolean
): string | undefined {
  const exact = aliases.find((alias) => token === alias)
  if (exact !== undefined) {
    return exact
  }
  const assigned = aliases.find((alias) => alias !== '--' && token.startsWith(`${alias}=`))
  if (assigned !== undefined) {
    return assigned
  }
  if (!allowPackedShortFlag) {
    return undefined
  }
  return aliases.find((alias) => matchesPackedShortFlag(token, alias))
}

function isKnownValueOption(token: string, valueOptions: readonly string[]): boolean {
  const eq = token.indexOf('=')
  const name = eq === -1 ? token : token.slice(0, eq)
  return valueOptions.includes(name)
}

export function findOptionOccurrence(
  tokens: readonly string[],
  aliases: readonly string[],
  stopAtTerminator: boolean,
  valueOptions: readonly string[] = [],
  startIndex = 0,
  /** False keeps the next token; 'required' consumes even a dash-leading operand. */
  takesValue: boolean | 'required' = true
): { index: number; consumed: number; value?: string } | null {
  for (let index = startIndex; index < tokens.length; index += 1) {
    const token = tokens[index]
    if (stopAtTerminator && token === '--') {
      break
    }
    const directAlias = matchOptionAlias(token, aliases, false)
    if (directAlias === undefined && isKnownValueOption(token, valueOptions)) {
      // Required option values can look like flags, including `--`; do not let a short alias prefix-match another known flag.
      if (valueOptions.includes(token)) {
        index += 1
      }
      continue
    }
    const alias = directAlias ?? matchOptionAlias(token, aliases, takesValue !== false)
    if (alias === undefined) {
      continue
    }
    const nextToken = tokens[index + 1]
    const consumesNext =
      takesValue &&
      token === alias &&
      nextToken !== undefined &&
      (takesValue === 'required' || !nextToken.startsWith('-'))
    const value = consumesNext
      ? nextToken
      : token !== alias
        ? token.slice(alias.length + (token[alias.length] === '=' ? 1 : 0))
        : undefined
    return { index, consumed: consumesNext ? 2 : 1, value }
  }
  return null
}
