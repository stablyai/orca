// Script shebangs choose the interpreter independently of the user’s terminal preference.

const POSIX_SHELL_BASENAMES = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'ash'])
// Accept only set-compatible flags; invocation-only flags abort the set -e runner or restrict setup.
const SET_OPTION_FLAG_PATTERN = /^[-+][abefhkmnptuvxBCEHP]+$/
// Require a name after -o/-euo or set would print its option table into the terminal.
const SET_LONG_OPTION_FLAG_PATTERN = /^[-+][abefhkmnptuvxBCEHP]*o$/
const SHELL_OPTION_NAME_PATTERN = /^[a-z_]+$/
// NAME=VALUE words after `env`, limited to values that `env -S` and a shell `export` read the same way.
const ENV_ASSIGNMENT_PATTERN =
  /^[A-Za-z_]\w*=(?:'[^'\\]*'|("?)(?:[^'"\\$`]|\$\{[A-Za-z_]\w*\})*\1)$/
const EXECUTION_SUPPRESSING_SHORT_FLAGS = /[nt]/g
const EXECUTION_SUPPRESSING_LONG_OPTIONS = new Set(['noexec', 'onecmd'])

export type SetupScriptShebang = {
  /** Lowercased interpreter basename, e.g. `bash` for `#!/usr/bin/env -S bash -e`. */
  interpreter: string
  /** Variables `env` sets for a POSIX shell, quoted for `export`, e.g. `['LC_ALL="C"']`. */
  envAssignments: string[]
  /** Interpreter flags the generated runner replays through `set`, e.g. `['-euo', 'pipefail']`. */
  shellOptions: string[]
}

/** True when `line` is a `#!` interpreter line (leading whitespace tolerated). */
export function isShebangLine(line: string): boolean {
  return line.trimStart().startsWith('#!')
}

/** Parses the script's leading `#!` line, or null when it has none. */
export function parseSetupScriptShebang(script: string): SetupScriptShebang | null {
  const firstLine = script.split('\n', 1)[0] ?? ''
  if (!isShebangLine(firstLine)) {
    return null
  }

  const tokens = firstLine.trim().slice(2).trim().split(/\s+/).filter(Boolean)
  const interpreterIndex = findInterpreterIndex(tokens)
  if (interpreterIndex === -1) {
    return null
  }

  const interpreter = executableBasename(tokens[interpreterIndex])
  if (!POSIX_SHELL_BASENAMES.has(interpreter)) {
    return { interpreter, envAssignments: [], shellOptions: [] }
  }
  return {
    interpreter,
    envAssignments: tokens
      .slice(0, interpreterIndex)
      .filter((token) => ENV_ASSIGNMENT_PATTERN.test(token))
      .map((token) => token.replace(/^(\w+=)([^'"]*)$/, '$1"$2"')),
    shellOptions: parseShellOptions(interpreter, tokens.slice(interpreterIndex + 1))
  }
}

/** True when the script's first line is a `#!` line naming a POSIX shell. */
export function scriptDeclaresPosixShell(script: string): boolean {
  const shebang = parseSetupScriptShebang(script)
  return shebang !== null && POSIX_SHELL_BASENAMES.has(shebang.interpreter)
}

/** Drops a leading `#!` line; the generated runner carries its own interpreter line. */
export function stripLeadingShebangLine(script: string): string {
  if (!isShebangLine(script.split('\n', 1)[0] ?? '')) {
    return script
  }
  const lineEnd = script.indexOf('\n')
  return lineEnd === -1 ? '' : script.slice(lineEnd + 1)
}

function findInterpreterIndex(tokens: string[]): number {
  let sawEnv = false
  for (let index = 0; index < tokens.length; index++) {
    const basename = executableBasename(tokens[index])
    // Why: `env` (and its `-S` split-string form) only forwards to the real interpreter.
    if (basename === '' || basename === 'env' || basename.startsWith('-')) {
      sawEnv ||= basename === 'env'
      continue
    }
    if (sawEnv && ENV_ASSIGNMENT_PATTERN.test(tokens[index])) {
      continue
    }
    return index
  }
  return -1
}

function parseShellOptions(interpreter: string, tokens: string[]): string[] {
  const options: string[] = []
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]
    if (interpreter !== 'bash' && token.includes('E')) {
      continue
    }
    if (SET_LONG_OPTION_FLAG_PATTERN.test(token)) {
      const optionName = tokens[index + 1]
      if (optionName && SHELL_OPTION_NAME_PATTERN.test(optionName)) {
        options.push(
          ...(EXECUTION_SUPPRESSING_LONG_OPTIONS.has(optionName)
            ? withoutExecutionSuppressingFlags(token.slice(0, -1))
            : [...withoutExecutionSuppressingFlags(token), optionName])
        )
        index++
      }
      continue
    }
    if (SET_OPTION_FLAG_PATTERN.test(token)) {
      options.push(...withoutExecutionSuppressingFlags(token))
    }
  }
  return options
}

/** `-n` (noexec) and `-t` (onecmd) skip body lines and still report success; companion flags stay. */
function withoutExecutionSuppressingFlags(flags: string): string[] {
  const kept = flags.replace(EXECUTION_SUPPRESSING_SHORT_FLAGS, '')
  return kept.length > 1 ? [kept] : []
}

function executableBasename(token: string): string {
  return (
    token
      .replaceAll('\\', '/')
      .split('/')
      .pop()
      ?.toLowerCase()
      .replace(/\.exe$/, '') ?? ''
  )
}
