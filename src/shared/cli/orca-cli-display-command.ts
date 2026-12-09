import { isCommandToolName } from '../native-chat/tools/native-chat-tool-activity'

/** How bot prompts launch this session's Orca CLI on POSIX shells; a login shell's PATH can name another install. */
export const ORCA_CLI_SHELL_LAUNCHER = '"${ORCA_CLI_COMMAND:-orca}"'

const RESERVED_PREFIX_WORDS = new Set([
  'if',
  'then',
  'elif',
  'else',
  'do',
  'while',
  'until',
  '!',
  '{'
])
const ENV_ASSIGNMENT_RE = /^[A-Za-z_]\w*=/
const WORD_BREAK_RE = /[ \t\r\n;&|()<>]/

type PendingHeredoc = { delimiter: string; stripTabs: boolean }

function scanArithmeticExpansionEnd(input: string, start: number): number {
  let i = start + 3
  let depth = 2
  while (i < input.length && depth > 0) {
    const ch = input[i]
    if (ch === '\\' && i + 1 < input.length) {
      i += 2
    } else if (ch === '(') {
      depth += 1
      i += 1
    } else if (ch === ')') {
      depth -= 1
      i += 1
    } else {
      i += 1
    }
  }
  return i
}

function scanWordEnd(input: string, start: number): number {
  let i = start
  while (i < input.length) {
    const ch = input[i]
    if (WORD_BREAK_RE.test(ch)) {
      break
    }
    if (ch === '$' && input.startsWith('$((', i)) {
      i = scanArithmeticExpansionEnd(input, i)
    } else if (ch === '\\') {
      i += i + 1 < input.length ? 2 : 1
    } else if (ch === "'") {
      const close = input.indexOf("'", i + 1)
      i = close === -1 ? input.length : close + 1
    } else if (ch === '"') {
      i += 1
      while (i < input.length && input[i] !== '"') {
        i += input[i] === '\\' && i + 1 < input.length ? 2 : 1
      }
      if (i < input.length) {
        i += 1
      }
    } else {
      i += 1
    }
  }
  return i
}

function unquoteHeredocDelimiter(raw: string): string {
  let out = ''
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]
    if (ch === '\\' && i + 1 < raw.length) {
      i += 1
      out += raw[i]
    } else if (ch === "'") {
      const close = raw.indexOf("'", i + 1)
      out += close === -1 ? raw.slice(i + 1) : raw.slice(i + 1, close)
      i = close === -1 ? raw.length : close
    } else if (ch === '"') {
      i += 1
      while (i < raw.length && raw[i] !== '"') {
        if (raw[i] === '\\' && i + 1 < raw.length) {
          i += 1
        }
        out += raw[i]
        i += 1
      }
    } else {
      out += ch
    }
  }
  return out
}

function consumeHeredocs(input: string, start: number, pending: PendingHeredoc[]): number {
  let i = start
  while (pending.length > 0 && i < input.length) {
    const heredoc = pending.shift()!
    while (i < input.length) {
      const nl = input.indexOf('\n', i)
      const lineEnd = nl === -1 ? input.length : nl
      let line = input.slice(i, lineEnd)
      if (line.endsWith('\r')) {
        line = line.slice(0, -1)
      }
      if (heredoc.stripTabs) {
        line = line.replace(/^\t+/, '')
      }
      i = nl === -1 ? input.length : nl + 1
      if (line === heredoc.delimiter) {
        break
      }
    }
  }
  return i
}

function rewriteDisplayCommand(input: string): string {
  const pendingHeredocs: PendingHeredoc[] = []
  let out = ''
  let i = 0
  let atCommandStart = true
  let expectTimeoutDuration = false
  let arithmeticEnd = 0

  while (i < input.length) {
    const ch = input[i]
    if (ch === '\n') {
      out += ch
      i += 1
      atCommandStart = true
      expectTimeoutDuration = false
      if (pendingHeredocs.length > 0) {
        const afterHeredocs = consumeHeredocs(input, i, pendingHeredocs)
        out += input.slice(i, afterHeredocs)
        i = afterHeredocs
      }
      continue
    }
    if (ch === ' ' || ch === '\t' || ch === '\r') {
      out += ch
      i += 1
      continue
    }
    if (ch === ';' || ch === '&' || ch === '|' || ch === '(') {
      // An arithmetic command: its `<<` is a shift. Still scanned, as `((a); b)` nests subshells.
      if (ch === '(' && input[i + 1] === '(' && i >= arithmeticEnd) {
        arithmeticEnd = scanArithmeticExpansionEnd(input, i - 1)
      }
      out += ch
      i += 1
      atCommandStart = true
      expectTimeoutDuration = false
      continue
    }
    if (ch === ')' || ch === '>') {
      out += ch
      i += 1
      atCommandStart = false
      expectTimeoutDuration = false
      continue
    }
    if (ch === '<') {
      if (input.startsWith('<<<', i)) {
        out += '<<<'
        i += 3
      } else if (input.startsWith('<<', i) && i >= arithmeticEnd) {
        const opStart = i
        const stripTabs = input[i + 2] === '-'
        i += stripTabs ? 3 : 2
        while (i < input.length && (input[i] === ' ' || input[i] === '\t')) {
          i += 1
        }
        const delimStart = i
        i = scanWordEnd(input, delimStart)
        const delimiter = unquoteHeredocDelimiter(input.slice(delimStart, i))
        if (delimiter) {
          pendingHeredocs.push({ delimiter, stripTabs })
        }
        out += input.slice(opStart, i)
      } else {
        out += ch
        i += 1
      }
      atCommandStart = false
      expectTimeoutDuration = false
      continue
    }
    if (ch === '#') {
      const nl = input.indexOf('\n', i)
      const end = nl === -1 ? input.length : nl
      out += input.slice(i, end)
      i = end
      continue
    }
    if (atCommandStart && input.startsWith(ORCA_CLI_SHELL_LAUNCHER, i)) {
      const end = i + ORCA_CLI_SHELL_LAUNCHER.length
      if (end === input.length || WORD_BREAK_RE.test(input[end])) {
        out += 'orca'
        i = end
        atCommandStart = false
        continue
      }
    }
    const wordEnd = Math.max(scanWordEnd(input, i), i + 1)
    const word = input.slice(i, wordEnd)
    out += word
    i = wordEnd
    if (expectTimeoutDuration) {
      expectTimeoutDuration = false
      atCommandStart = true
    } else if (atCommandStart) {
      if (word === 'timeout') {
        expectTimeoutDuration = true
        atCommandStart = false
      } else if (!RESERVED_PREFIX_WORDS.has(word) && !ENV_ASSIGNMENT_RE.test(word)) {
        atCommandStart = false
      }
    }
  }
  return out
}

/** A shell tool's command as the owner reads it: the launcher reads `orca` where it runs, and a search for it stays as written. Display only. */
export function orcaCliDisplayToolInput(
  toolName: string | null | undefined,
  input: string
): string {
  return input.includes(ORCA_CLI_SHELL_LAUNCHER) && isCommandToolName(toolName ?? '')
    ? rewriteDisplayCommand(input)
    : input
}
