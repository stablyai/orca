/** Resolve the entrypoint within interpreter argv separately from recognizing which agent it names. */
import { NODE_INTERPRETER_OPTIONS_WITH_VALUE } from './node-interpreter-options'

const PROCESS_EXTENSION_RE = /\.(?:exe|cmd|bat|ps1)$/i

const STATIC_INTERPRETER_PROCESS_NAMES = new Set([
  'node',
  'python',
  'python3',
  'bash',
  'zsh',
  'sh',
  'fish',
  'pwsh',
  'powershell'
])

export const PYTHON_PROCESS_RE = /^python(?:\d+(?:\.\d+)*)?$/

export function isInterpreterProcessName(normalized: string): boolean {
  return STATIC_INTERPRETER_PROCESS_NAMES.has(normalized) || PYTHON_PROCESS_RE.test(normalized)
}

export function tokenizeCommandLine(commandLine: string): string[] {
  const tokens: string[] = []
  let current = ''
  let quote: '"' | "'" | null = null
  let escaped = false
  for (let index = 0; index < commandLine.length; index += 1) {
    const char = commandLine[index]
    if (escaped) {
      current += char
      escaped = false
      continue
    }
    if (char === '\\' && quote !== "'") {
      const next = commandLine[index + 1]
      if (next && (/\s/.test(next) || next === '"' || next === "'" || next === '\\')) {
        escaped = true
        continue
      }
    }
    if ((char === '"' || char === "'") && quote === null) {
      quote = char
      continue
    }
    if (quote === char) {
      quote = null
      continue
    }
    if (/\s/.test(char) && quote === null) {
      if (current) {
        tokens.push(current)
        current = ''
      }
      continue
    }
    current += char
  }
  if (current) {
    tokens.push(current)
  }
  return tokens
}

/** `index` is the last token the entrypoint occupies (`-maider` for an attached module); its own arguments follow. */
export type InterpreterEntrypoint = { token: string; index: number; pythonModule: boolean }

/** `value`: the next token is this option's value; `unknown`: an unlisted option whose value may be the next token. */
type InterpreterOption = 'inline' | 'module' | 'value' | 'flag' | 'unknown'

const NODE_INLINE_SOURCE_OPTIONS = new Set([
  '-e',
  '--eval',
  '-p',
  '--print',
  '-pe',
  '-c',
  '--check'
])
// getopt families: the first short-option letter that matters is `c` (inline source), Python's `m`, or one taking a value.
const SHORT_OPTION_GRAMMAR: Record<'python' | 'fish', RegExp> = {
  python: /[cmWX]/,
  fish: /[cCpdfDo]/
}
const SHELL_LONG_OPTIONS_WITH_VALUE = new Set(['--rcfile', '--init-file'])

function classifyShortOptions(
  letters: string,
  family: 'python' | 'fish' | 'shell'
): InterpreterOption {
  // bash and sh read each letter alone: `c` anywhere means inline source; `o`/`O` anywhere take the next token.
  if (family === 'shell') {
    if (letters.includes('c')) {
      return 'inline'
    }
    return /[oO]/.test(letters) ? 'value' : 'flag'
  }
  const match = SHORT_OPTION_GRAMMAR[family].exec(letters)
  if (!match) {
    return 'flag'
  }
  if (match[0] === 'c') {
    return 'inline'
  }
  if (match[0] === 'm') {
    return 'module'
  }
  // getopt: a value-taking letter takes the rest of the cluster, else the next token.
  return match.index + 1 < letters.length ? 'flag' : 'value'
}

function classifyNamedOption(token: string, withValue: ReadonlySet<string>): InterpreterOption {
  if (token.includes('=')) {
    return 'flag'
  }
  return withValue.has(token) ? 'value' : 'unknown'
}

// PowerShell accepts any prefix of a parameter name, case-insensitively, after one or two dashes.
function isPowerShellInlineSourceOption(token: string): boolean {
  const name = token.replace(/^--?/, '').toLowerCase()
  return (
    name.length > 0 &&
    ('command'.startsWith(name) ||
      'encodedcommand'.startsWith(name) ||
      ['ec', 'cwa', 'commandwithargs'].includes(name))
  )
}

type InterpreterFamily = 'node' | 'python' | 'powershell' | 'fish' | 'shell'

function interpreterFamily(interpreter: string): InterpreterFamily {
  if (interpreter === 'node') {
    return 'node'
  }
  if (interpreter === 'pwsh' || interpreter === 'powershell') {
    return 'powershell'
  }
  if (interpreter === 'fish') {
    return 'fish'
  }
  return PYTHON_PROCESS_RE.test(interpreter) ? 'python' : 'shell'
}

function classifyInterpreterOption(
  token: string,
  family: InterpreterFamily
): InterpreterOption | null {
  if (token.length < 2 || !(token[0] === '-' || (family === 'shell' && token[0] === '+'))) {
    return null
  }
  if (family === 'node') {
    return NODE_INLINE_SOURCE_OPTIONS.has(token.split('=', 1)[0] ?? '')
      ? 'inline'
      : classifyNamedOption(token, NODE_INTERPRETER_OPTIONS_WITH_VALUE)
  }
  if (family === 'powershell') {
    return isPowerShellInlineSourceOption(token) ? 'inline' : 'unknown'
  }
  if (!token.startsWith('--')) {
    return classifyShortOptions(token.slice(1), family)
  }
  if (family === 'python') {
    return token === '--check-hash-based-pycs' ? 'value' : 'flag'
  }
  if (family === 'fish' && (token === '--command' || token.startsWith('--command='))) {
    return 'inline'
  }
  return classifyNamedOption(token, SHELL_LONG_OPTIONS_WITH_VALUE)
}

// Inspect script paths only; prompt text mentioning another agent must not confer process identity.
function tokenLooksLikeScriptPath(token: string): boolean {
  return token.includes('/') || token.includes('\\') || PROCESS_EXTENSION_RE.test(token)
}

/**
 * The script or Python module an interpreter runs, or for inline source (`-c`, `-e`, `-Command`) the index of the
 * token after the option; ps flattens argv, so that source runs to the end of the line.
 */
export function scanInterpreterArgv(
  tokens: readonly string[],
  firstNormalized: string
): InterpreterEntrypoint | { inlineSourceIndex: number } | null {
  if (!isInterpreterProcessName(firstNormalized)) {
    return null
  }
  const family = interpreterFamily(firstNormalized)
  let mayBeOptionValue = false
  for (let index = 1; index < tokens.length; index += 1) {
    const token = tokens[index]
    // POSIX shells read a lone `-` as `--` (`#!/bin/sh -`); Node and Python read the script from stdin.
    if (token === '--' || (family === 'shell' && token === '-')) {
      const script = tokens[index + 1]
      return script !== undefined && tokenLooksLikeScriptPath(script)
        ? { token: script, index: index + 1, pythonModule: false }
        : null
    }
    const option = classifyInterpreterOption(token, family)
    if (option === 'inline') {
      return { inlineSourceIndex: index + 1 }
    }
    if (option === 'module') {
      // `-m` ends Python's options; the module may be attached (`-maider`).
      const attached = token.slice(token.indexOf('m', 1) + 1)
      const moduleIndex = attached ? index : index + 1
      const moduleName = attached || tokens[moduleIndex]
      return moduleName ? { token: moduleName, index: moduleIndex, pythonModule: true } : null
    }
    if (option) {
      if (option === 'value') {
        index += 1
      }
      mayBeOptionValue = option === 'unknown'
      continue
    }
    if (tokenLooksLikeScriptPath(token)) {
      return { token, index, pythonModule: false }
    }
    // The first positional is the script; later tokens are its own arguments.
    if (!mayBeOptionValue) {
      return null
    }
    mayBeOptionValue = false
  }
  return null
}

/** The script or Python module an interpreter runs; null for inline source. */
export function findInterpreterEntrypoint(
  tokens: readonly string[],
  firstNormalized: string
): InterpreterEntrypoint | null {
  const argv = scanInterpreterArgv(tokens, firstNormalized)
  return argv && 'token' in argv ? argv : null
}

export function comparablePath(token: string): string {
  const path = token
    .trim()
    .replace(/^["']|["']$/g, '')
    .replace(/\\/g, '/')
    .toLowerCase()
  // Why: npm's local `.bin` shims and Qwen's standalone launcher run `<dir>/../<script>` paths.
  const prefix = /^\/*/.exec(path)?.[0] ?? ''
  const segments: string[] = []
  for (const segment of path.slice(prefix.length).split('/')) {
    if (segment === '' || segment === '.') {
      continue
    }
    if (segment === '..' && segments.length > 0 && segments.at(-1) !== '..') {
      segments.pop()
      continue
    }
    segments.push(segment)
  }
  return prefix + segments.join('/')
}
