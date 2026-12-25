export class UnclosedShellQuoteError extends Error {
  constructor() {
    super('Command has an unclosed quote.')
    this.name = 'UnclosedShellQuoteError'
  }
}

/**
 * Browser exec splits on spaces and tabs. Quote a value with single or double quotes to keep either inside it.
 * `\"` is a literal quote outside single quotes, and so is an unquoted `\'`; `\\` before such a quote is one backslash.
 * Throws `UnclosedShellQuoteError` when a quote is left open.
 */
export function parseShellArgs(input: string): string[] {
  const args: string[] = []
  let current = ''
  let inDouble = false
  let inSingle = false
  // A closed empty quote is still a word, so later arguments keep their positions.
  let wordStarted = false

  for (let i = 0; i < input.length; i++) {
    const ch = input[i]
    if (ch === '\\' && !inSingle) {
      let end = i
      while (input[end] === '\\') {
        end++
      }
      const run = end - i
      const next = input[end]
      wordStarted = true
      // Only backslashes ending at a quote escape; others stay literal so Windows paths and `\n` in scripts survive.
      // In double quotes a single quote needs no escape, so a script's `'it\'s'` keeps its backslash.
      if (next === '"' || (next === "'" && !inDouble)) {
        current += '\\'.repeat(Math.floor(run / 2))
        // An odd backslash escapes the quote; an even run leaves it to open or close a quoted part.
        if (run % 2 === 1) {
          current += next
          i = end
        } else {
          i = end - 1
        }
      } else {
        current += input.slice(i, end)
        i = end - 1
      }
      continue
    }
    if (ch === '"' && !inSingle) {
      if (inDouble) {
        wordStarted = true
      }
      inDouble = !inDouble
    } else if (ch === "'" && !inDouble) {
      if (inSingle) {
        wordStarted = true
      }
      inSingle = !inSingle
    } else if ((ch === ' ' || ch === '\t') && !inDouble && !inSingle) {
      if (wordStarted) {
        args.push(current)
        current = ''
        wordStarted = false
      }
    } else {
      current += ch
      wordStarted = true
    }
  }
  if (inDouble || inSingle) {
    throw new UnclosedShellQuoteError()
  }
  if (wordStarted) {
    args.push(current)
  }
  return args
}
