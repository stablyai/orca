const SUBCOMMANDS = new Set([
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

// cli.py first_message() consumes the token after these exact spellings before argparse runs.
const FIRST_MESSAGE_VALUE_OPTIONS = new Set([
  '-p',
  '--print',
  '--model',
  '--effort',
  '--provider',
  '--api-base',
  '--api-key-env'
])

const OPTION_CHOICES: Record<string, ReadonlySet<string>> = {
  '--effort': new Set(['none', 'low', 'medium', 'high', 'xhigh', 'max', 'persistent']),
  '--provider': new Set(['openai-responses', 'openai-chat', 'anthropic', 'copilot'])
}

type OptionSpec = {
  name: string
  nargs: 0 | 1 | '?'
  kind: 'exit' | 'task' | 'value' | 'flag'
  long: boolean
}

type ParsedOption = OptionSpec & {
  explicit?: string
  shortCluster?: string
  unknown?: boolean
  error?: boolean
}

const LONG_OPTION_LIST: readonly OptionSpec[] = [
  { name: '--version', nargs: 0, kind: 'exit', long: true },
  { name: '--print', nargs: 1, kind: 'task', long: true },
  { name: '--json', nargs: 0, kind: 'flag', long: true },
  { name: '--continue', nargs: 0, kind: 'flag', long: true },
  { name: '--resume', nargs: '?', kind: 'flag', long: true },
  { name: '--fork', nargs: 0, kind: 'flag', long: true },
  { name: '--fork-session', nargs: 0, kind: 'flag', long: true },
  { name: '--model', nargs: 1, kind: 'value', long: true },
  { name: '--effort', nargs: 1, kind: 'value', long: true },
  { name: '--provider', nargs: 1, kind: 'value', long: true },
  { name: '--api-base', nargs: 1, kind: 'value', long: true },
  { name: '--api-key-env', nargs: 1, kind: 'value', long: true },
  { name: '--help', nargs: 0, kind: 'exit', long: true }
]

const LONG_OPTIONS = new Map(LONG_OPTION_LIST.map((spec) => [spec.name, spec]))

const SHORT_OPTIONS: Record<string, OptionSpec> = {
  h: { name: '--help', nargs: 0, kind: 'exit', long: false },
  p: { name: '--print', nargs: 1, kind: 'task', long: false },
  c: { name: '--continue', nargs: 0, kind: 'flag', long: false }
}

function isNegativeNumber(token: string): boolean {
  return /^-\d+$|^-\d*\.\d+$/.test(token)
}

function classifyOptional(token: string): ParsedOption | null {
  if (!token || token[0] !== '-') {
    return null
  }
  const exact = LONG_OPTIONS.get(token)
  if (exact) {
    return { ...exact }
  }
  if (token.length === 1) {
    return null
  }
  if (token.startsWith('--')) {
    const equalsAt = token.indexOf('=')
    const body = equalsAt === -1 ? token : token.slice(0, equalsAt)
    const explicit = equalsAt === -1 ? undefined : token.slice(equalsAt + 1)
    const exactBase = LONG_OPTIONS.get(body)
    if (equalsAt !== -1 && exactBase) {
      return { ...exactBase, explicit }
    }
    const matches = LONG_OPTION_LIST.filter((spec) => spec.name.startsWith(body))
    if (matches.length !== 1) {
      return { name: token, nargs: 0, kind: 'flag', long: true, error: true }
    }
    return { ...matches[0], explicit }
  }
  const short = Object.hasOwn(SHORT_OPTIONS, token[1]!) ? SHORT_OPTIONS[token[1]!] : undefined
  if (short) {
    return {
      ...short,
      explicit: token.slice(2) || undefined,
      shortCluster: token.slice(1)
    }
  }
  if (isNegativeNumber(token) || token.includes(' ')) {
    return null
  }
  return { name: token, nargs: 0, kind: 'flag', long: false, unknown: true }
}

/** Mirrors Freehand 0.2.2 cli.py `first_message()` pre-pass: strips one leading non-subcommand word into `first`. */
function splitFirstMessage(argv: readonly string[]): { rest: string[]; hasFirst: boolean } {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!
    if (arg === '--') {
      break
    }
    if (arg.startsWith('-')) {
      i += FIRST_MESSAGE_VALUE_OPTIONS.has(arg) ? 1 : 0
      if (
        arg === '--resume' &&
        i + 1 < argv.length &&
        !argv[i + 1]!.startsWith('-') &&
        !SUBCOMMANDS.has(argv[i + 1]!)
      ) {
        i += 1
      }
      continue
    }
    if (SUBCOMMANDS.has(arg)) {
      break
    }
    return { rest: [...argv.slice(0, i), ...argv.slice(i + 1)], hasFirst: true }
  }
  return { rest: [...argv], hasFirst: false }
}

function isFreehandInteractiveRepl(argv: readonly string[]): boolean {
  const { rest, hasFirst } = splitFirstMessage(argv)
  const options = new Map<number, ParsedOption>()
  let pattern = ''
  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i]!
    if (token === '--') {
      pattern += '-'
      for (let j = i + 1; j < rest.length; j += 1) {
        pattern += 'A'
      }
      break
    }
    const option = classifyOptional(token)
    if (option === null) {
      pattern += 'A'
    } else {
      pattern += 'O'
      options.set(i, option)
    }
  }

  let hasTask = false
  let provider: string | null = null
  let apiBase: string | null = null
  let model: string | null = null

  const applyValue = (spec: OptionSpec, value: string): boolean => {
    const choices = OPTION_CHOICES[spec.name]
    if (choices && !choices.has(value)) {
      return false
    }
    if (spec.kind === 'task') {
      hasTask = true
    }
    if (spec.name === '--provider') {
      provider = value
    }
    if (spec.name === '--api-base') {
      apiBase = value
    }
    if (spec.name === '--model') {
      model = value
    }
    return true
  }

  let i = 0
  let sawPromptTailWord = false
  while (i < rest.length) {
    if (pattern[i] !== 'O') {
      // macOS ps command= drops quotes: `freehand "fix status failed"` and `freehand fix status failed` arrive as
      // the same tokens. Only the first leftover positional can dispatch a subcommand (`hello acp` runs `acp`); later
      // words are prompt text. Tradeoff: a quoted prompt like "fix status failed" can lose REPL identity because
      // status is a subcommand, but keeping that filter keeps long-lived acp/web servers out of TUI handling.
      if (
        pattern[i] !== 'A' ||
        !hasFirst ||
        hasTask ||
        (!sawPromptTailWord && SUBCOMMANDS.has(rest[i]!))
      ) {
        return false
      }
      sawPromptTailWord = true
      i += 1
      continue
    }
    const option = options.get(i)
    if (!option || option.error || option.unknown) {
      return false
    }

    if (option.long) {
      if (option.kind === 'exit' || (option.explicit !== undefined && option.nargs === 0)) {
        return false
      }
      if (option.nargs === 0) {
        i += 1
        continue
      }
      if (option.nargs === '?') {
        i += option.explicit === undefined && pattern[i + 1] === 'A' ? 2 : 1
        continue
      }
      const value =
        option.explicit !== undefined
          ? option.explicit
          : pattern[i + 1] === 'A'
            ? rest[i + 1]
            : undefined
      if (value === undefined || !applyValue(option, value)) {
        return false
      }
      i += option.explicit !== undefined ? 1 : 2
      continue
    }

    let cluster = option.shortCluster ?? ''
    let nextIndex = i + 1
    while (cluster.length > 0) {
      const spec = Object.hasOwn(SHORT_OPTIONS, cluster[0]!)
        ? SHORT_OPTIONS[cluster[0]!]
        : undefined
      if (!spec || spec.kind === 'exit') {
        return false
      }
      if (spec.nargs === 0) {
        cluster = cluster.slice(1)
        continue
      }
      const explicit = cluster.slice(1) || undefined
      const value =
        explicit !== undefined ? explicit : pattern[i + 1] === 'A' ? rest[i + 1] : undefined
      if (value === undefined || !applyValue(spec, value)) {
        return false
      }
      if (explicit === undefined) {
        nextIndex = i + 2
      }
      cluster = ''
    }
    i = nextIndex
  }

  if (provider === 'openai-chat' && !(apiBase && model)) {
    return false
  }
  if (hasTask && hasFirst) {
    return false
  }
  return !hasTask
}

/** Matchers receive the agent's own argv (`tokens[0]` is the binary or Python console-script entrypoint). */
export function isFreehandNonInteractiveCommand(tokens: readonly string[]): boolean {
  return !isFreehandInteractiveRepl(tokens.slice(1))
}
