// `freehand`'s subcommands print and exit; only a bare `freehand` (or `freehand` with session options) opens its REPL.
const FREEHAND_SUBCOMMANDS = new Set([
  'login',
  'logout',
  'status',
  'models',
  'sessions',
  'trace',
  'skills',
  'mcp',
  'acp',
  'web',
  'stats',
  'doctor',
  'gc',
  'update',
  'check'
])

type FreehandOption =
  | 'print'
  | 'json'
  | 'continue'
  | 'resume'
  | 'fork'
  | 'model'
  | 'effort'
  | 'provider'
  | 'api-base'
  | 'api-key-env'
  | 'help'
  | 'version'

const FREEHAND_LONG_OPTIONS: Record<string, FreehandOption> = {
  '--print': 'print',
  '--json': 'json',
  '--continue': 'continue',
  '--resume': 'resume',
  '--fork': 'fork',
  '--fork-session': 'fork',
  '--model': 'model',
  '--effort': 'effort',
  '--provider': 'provider',
  '--api-base': 'api-base',
  '--api-key-env': 'api-key-env',
  '--help': 'help',
  '--version': 'version'
}

// Options that take the next token as their value, so it is not mistaken for a subcommand.
const FREEHAND_VALUE_OPTIONS = new Set<FreehandOption>([
  'model',
  'effort',
  'provider',
  'api-base',
  'api-key-env'
])

/** argparse accepts any unambiguous long-option prefix; several matches are an error, not a match. */
function freehandLongOption(
  token: string
): { option: FreehandOption; inlineValue: boolean } | null {
  const eq = token.indexOf('=')
  const name = eq === -1 ? token : token.slice(0, eq)
  const exact = FREEHAND_LONG_OPTIONS[name]
  if (exact !== undefined) {
    return { option: exact, inlineValue: eq !== -1 }
  }
  const matches = Object.keys(FREEHAND_LONG_OPTIONS).filter((candidate) =>
    candidate.startsWith(name)
  )
  if (matches.length !== 1) {
    return null
  }
  return { option: FREEHAND_LONG_OPTIONS[matches[0]!]!, inlineValue: eq !== -1 }
}

// cli.py's `first_message`: a leading word that is not a subcommand becomes the REPL's first message
// and is removed before argparse runs, so `freehand hello acp` still reaches the `acp` subcommand.
const FREEHAND_FIRST_MESSAGE_VALUE_OPTIONS = new Set([
  '-p',
  '--print',
  '--model',
  '--effort',
  '--provider',
  '--api-base',
  '--api-key-env'
])

function withoutFirstMessage(tokens: readonly string[]): readonly string[] {
  let index = 1
  while (index < tokens.length) {
    const token = tokens[index]!
    if (token === '--') {
      return tokens
    }
    if (token.startsWith('-')) {
      index += FREEHAND_FIRST_MESSAGE_VALUE_OPTIONS.has(token) ? 2 : 1
      const next = tokens[index]
      if (
        token === '--resume' &&
        next !== undefined &&
        !next.startsWith('-') &&
        !FREEHAND_SUBCOMMANDS.has(next)
      ) {
        index += 1
      }
      continue
    }
    if (FREEHAND_SUBCOMMANDS.has(token)) {
      return tokens
    }
    return [...tokens.slice(0, index), ...tokens.slice(index + 1)]
  }
  return tokens
}

// `-p`/`--print` runs one headless task; neither it nor a subcommand hosts the REPL.
export function isFreehandHeadlessOneShotCommand(argv: readonly string[]): boolean {
  const tokens = withoutFirstMessage(argv)
  for (let index = 1; index < tokens.length; index += 1) {
    const token = tokens[index]!
    // Why: `--` turns the rest into positionals, which this CLI has no room for.
    if (token === '--') {
      return false
    }
    if (token.startsWith('--')) {
      const parsed = freehandLongOption(token)
      if (parsed === null) {
        continue
      }
      if (parsed.option === 'print') {
        return true
      }
      // argparse's optional value: a following word (not another option) is the session id.
      if (parsed.option === 'resume') {
        const next = tokens[index + 1]
        if (!parsed.inlineValue && next !== undefined && !next.startsWith('-')) {
          index += 1
        }
        continue
      }
      if (FREEHAND_VALUE_OPTIONS.has(parsed.option) && !parsed.inlineValue) {
        index += 1
      }
      continue
    }
    if (token.startsWith('-') && token.length > 1) {
      // Short options read one letter at a time; `-p TASK` takes the rest of the token, `-pfix` included.
      for (let flag = 1; flag < token.length; flag += 1) {
        const letter = token[flag]
        if (letter === 'p') {
          return true
        }
        if (letter !== 'c' && letter !== 'h') {
          break
        }
      }
      continue
    }
    return FREEHAND_SUBCOMMANDS.has(token)
  }
  return false
}
