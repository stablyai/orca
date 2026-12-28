export const TERMINAL_QUICK_COMMAND_PLACEHOLDER_NAMES = [
  'file',
  'relativeFile',
  'fileBasename',
  'fileDirname',
  'workspaceFolder'
] as const

export type TerminalQuickCommandPlaceholderName =
  (typeof TERMINAL_QUICK_COMMAND_PLACEHOLDER_NAMES)[number]

export type TerminalQuickCommandPlaceholderContext = {
  filePath: string | null
  relativePath: string | null
  workspaceFolder: string | null
}

export type TerminalQuickCommandPlaceholderResult =
  | { status: 'ok'; command: string }
  | { status: 'missing-file' }
  | { status: 'missing-workspace' }
  | { status: 'unsafe-path' }

// Why: values are pasted into a shell line, so a file named `$(touch x).py` would run even inside
// the documented `"${file}"` quoting. `!` is bash history expansion and `%NAME%` is a cmd.exe
// variable; both expand inside double quotes too. PowerShell reads U+201C-U+201E as double quotes.
const UNSAFE_PATH_VALUE = /[\p{Cc}$`"!\u201C-\u201E]|%[^%]+%/u

// Why: inert inside plain double quotes, but they end `'${file}'` or chain a bare `${file}`.
// PowerShell reads U+2018-U+201B as single quotes.
const UNSAFE_PATH_VALUE_OUTSIDE_DOUBLE_QUOTES = /[';&|<>()\u2018-\u201B]/

// Why: bash, including Git Bash on Windows, reads `"D:\"` as an escaped quote. The rest of the line
// then shifts in or out of quoting, so even a drive root can let a later path run as code.
const TRAILING_BACKSLASH = /\\$/

// Why: these run their arguments as shell code, which drops the outer quotes around a path.
const REPARSING_COMMAND =
  /(?:^|[^\w-])(?:(?:ba|z|da|k|mk|a|fi|c|tc)?sh|cmd|powershell|pwsh|wsl|eval|iex|invoke-expression|ssh|su|xargs|parallel|watch|env\s+-S)(?![\w-])/i

const PLACEHOLDER_NAME_SET = new Set<string>(TERMINAL_QUICK_COMMAND_PLACEHOLDER_NAMES)

const PLACEHOLDER_PATTERN = /\$\{(file|relativeFile|fileBasename|fileDirname|workspaceFolder)\}/g

export function terminalQuickCommandUsesPlaceholders(command: string): boolean {
  return /\$\{(?:file|relativeFile|fileBasename|fileDirname|workspaceFolder)\}/.test(command)
}

export function substituteTerminalQuickCommandPlaceholders(
  command: string,
  context: TerminalQuickCommandPlaceholderContext
): TerminalQuickCommandPlaceholderResult {
  let missingFile = false
  let missingWorkspace = false
  let unsafePath = false
  const usable = (value: string, offset: number): string => {
    unsafePath ||=
      UNSAFE_PATH_VALUE.test(value) ||
      TRAILING_BACKSLASH.test(value) ||
      (UNSAFE_PATH_VALUE_OUTSIDE_DOUBLE_QUOTES.test(value) &&
        !isPlainlyDoubleQuoted(command, offset))
    return value
  }
  const next = command.replace(PLACEHOLDER_PATTERN, (match, name: string, offset: number) => {
    if (!isPlaceholderName(name)) {
      return match
    }
    if (name !== 'workspaceFolder') {
      const value = filePlaceholderValue(name, context)
      if (value === null) {
        missingFile = true
        return match
      }
      return usable(value, offset)
    }
    if (!context.workspaceFolder) {
      missingWorkspace = true
      return match
    }
    return usable(context.workspaceFolder, offset)
  })
  if (missingFile) {
    return { status: 'missing-file' }
  }
  if (missingWorkspace) {
    return { status: 'missing-workspace' }
  }
  if (unsafePath) {
    return { status: 'unsafe-path' }
  }
  return { status: 'ok', command: next }
}

export function fileBasename(filePath: string): string {
  const separator = lastPathSeparatorIndex(filePath)
  return separator === -1 ? filePath : filePath.slice(separator + 1)
}

export function fileDirname(filePath: string): string {
  const separator = lastPathSeparatorIndex(filePath)
  if (separator < 0) {
    return '.'
  }
  if (separator === 0) {
    return filePath.slice(0, 1)
  }
  // Keep `C:\` rather than `C:` for a file at the drive root.
  if (separator === 2 && filePath.charAt(1) === ':') {
    return filePath.slice(0, separator + 1)
  }
  return filePath.slice(0, separator)
}

// Why: nesting and escapes differ by shell, so only simple double quotes count as quoted. Text that
// a second shell parses loses these quotes, so there the path is treated as unquoted.
function isPlainlyDoubleQuoted(command: string, offset: number): boolean {
  if (/['`\u2018-\u201E]|\\"|\$\(/.test(command) || REPARSING_COMMAND.test(command)) {
    return false
  }
  const quotesBefore = command.slice(0, offset).match(/"/g)?.length ?? 0
  if (quotesBefore % 2 === 0) {
    return false
  }
  const start = command.lastIndexOf('"', offset) + 1
  const end = command.indexOf('"', offset)
  // `"eslint ${file}"` is a command line handed to another program, not one path argument.
  return end !== -1 && !/\s/.test(command.slice(start, end))
}

function isPlaceholderName(name: string): name is TerminalQuickCommandPlaceholderName {
  return PLACEHOLDER_NAME_SET.has(name)
}

// Why: a path rooted at a single `/` is POSIX, where a backslash is an ordinary filename character.
function lastPathSeparatorIndex(filePath: string): number {
  if (/^\/(?!\/)/.test(filePath)) {
    return filePath.lastIndexOf('/')
  }
  return Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'))
}

function filePlaceholderValue(
  name: Exclude<TerminalQuickCommandPlaceholderName, 'workspaceFolder'>,
  context: TerminalQuickCommandPlaceholderContext
): string | null {
  switch (name) {
    case 'file':
      return nonempty(context.filePath)
    case 'relativeFile':
      return nonempty(context.relativePath)
    case 'fileBasename': {
      const path = nonempty(context.filePath)
      return path ? fileBasename(path) : null
    }
    case 'fileDirname': {
      const path = nonempty(context.filePath)
      return path ? fileDirname(path) : null
    }
  }
}

function nonempty(value: string | null): string | null {
  return value && value.trim().length > 0 ? value : null
}
