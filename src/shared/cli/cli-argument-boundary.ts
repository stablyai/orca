export const CLI_GLOBAL_VALUE_FLAGS: readonly string[] = ['pairing-code', 'environment']
export const CLI_GLOBAL_FLAGS: readonly string[] = ['help', 'json', ...CLI_GLOBAL_VALUE_FLAGS]

export const CLI_BOOLEAN_FLAGS = new Set([
  'accept-changed-state',
  'active-only',
  'activate',
  'agent-wait',
  'all',
  'allow-failed-archive-hook',
  'allow-public',
  'allow-system-shortcut',
  'annotate',
  'attachments',
  'check',
  'children',
  'clear-filters',
  'clear-name',
  'comments',
  'compact',
  'connect',
  'current',
  'current-json',
  'current-sqlite',
  'debug',
  'delete-branch',
  'delta',
  'dry-run',
  'enter',
  'everyone',
  'focus',
  'grant-desktop-control',
  'grant-webhooks',
  'force',
  'fresh',
  'full',
  'full-tree',
  'gone',
  'h',
  'help',
  'if-changed',
  'inject',
  'include-archived',
  'include-remote',
  'include-visual-layouts',
  'index-status',
  'interactive',
  'interrupt',
  'join',
  'keep-open',
  'json',
  'latest-json',
  'local',
  'messages',
  'me',
  'mobile',
  'mobile-pairing',
  'new-window',
  'no-pairing',
  'no-screenshot',
  'screen',
  'parent-current',
  'pending-questions',
  'provision',
  'ready',
  'recipe-json',
  'refuse-public',
  'reclaim-stale-lock',
  'references',
  'relations',
  'relay',
  'remove',
  'removed',
  'reinstall',
  'restore-window',
  'return-preamble',
  'rotate',
  'rotate-secret',
  'run-hooks',
  'run-setup',
  'secret-stdin',
  'show-profile',
  'staged',
  'supervise',
  'switch',
  'tab',
  'takeover-legacy',
  'tasks',
  'text-stdin',
  'unread',
  'urls',
  'value-stdin',
  'wait',
  'yes'
])

/** Only `=false` turns a global switch off; any other value keeps it on. */
export function isCliSwitchValueOn(value: string): boolean {
  return value !== 'false'
}

function flagCanTakeNextToken(token: string): boolean {
  return token !== '--' && !token.includes('=') && !CLI_BOOLEAN_FLAGS.has(token.slice(2))
}

/** The words the CLI reads as the command path, as its parser does: a flag that isn't boolean takes
 *  the next word as its value, so `--bot open` names a bot while `--json open` is still `open`. */
export function cliPositionalWords(args: readonly string[]): string[] {
  const positional: string[] = []
  for (let index = 0; index < args.length; index++) {
    const word = args[index]
    if (!word.startsWith('--')) {
      positional.push(word)
    } else if (
      flagCanTakeNextToken(word) &&
      index + 1 < args.length &&
      !args[index + 1].startsWith('--')
    ) {
      index++
    }
  }
  return positional
}

/** For each index, where the first word after any run of flags sits; one pass keeps long flag runs linear. */
function wordIndexesAfterFlags(argv: readonly string[]): Uint32Array {
  // Two extra slots: a trailing value flag looks past the end.
  const wordIndexes = new Uint32Array(argv.length + 2)
  for (let index = wordIndexes.length - 1; index >= 0; index -= 1) {
    const token = argv[index]
    wordIndexes[index] = token?.startsWith('--')
      ? wordIndexes[index + (flagCanTakeNextToken(token) ? 2 : 1)]
      : index
  }
  return wordIndexes
}

function commandPathStartsAt(
  argv: readonly string[],
  wordIndexes: Uint32Array,
  tokenIndex: number,
  path: readonly string[]
): boolean {
  let cursor = tokenIndex
  for (const part of path) {
    cursor = wordIndexes[cursor]
    if (argv[cursor] !== part) {
      return false
    }
    cursor += 1
  }
  return true
}

export function findCliCommandIndex(
  argv: readonly string[],
  commandPaths: readonly (readonly string[])[],
  knownValueFlags: readonly string[] = []
): number {
  const wordIndexes = wordIndexesAfterFlags(argv)
  const startsCommandAt = (index: number): boolean =>
    commandPaths.some((path) => commandPathStartsAt(argv, wordIndexes, index, path))

  for (let index = 0; index < argv.length;) {
    const token = argv[index]
    if (!token.startsWith('--')) {
      return startsCommandAt(index) ? index : -1
    }

    const next = argv[index + 1]
    const takesNext =
      flagCanTakeNextToken(token) &&
      next !== undefined &&
      !next.startsWith('--') &&
      (knownValueFlags.includes(token.slice(2)) ||
        !(startsCommandAt(index + 1) && !startsCommandAt(index + 2)))

    index += takesNext ? 2 : 1
  }
  return -1
}
