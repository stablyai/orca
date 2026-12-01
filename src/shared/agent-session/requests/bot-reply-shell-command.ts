import type { AgentJournalToolCallItem } from '../journal/agent-session-journal-types'
import { isCommandToolName } from '../../native-chat/tools/native-chat-tool-activity'
import { shellCommandOnlyReads } from './tool-call-side-effects'

const SHELL_WRAPPER_SINGLE =
  /^(?:(?:\/usr|\/usr\/local|\/opt\/homebrew)?\/bin\/)?(?:ba|z)?sh[ \t]+-l?c[ \t]+'((?:[^']|'\\'')*)'$/
const SHELL_WRAPPER_DOUBLE =
  /^(?:(?:\/usr|\/usr\/local|\/opt\/homebrew)?\/bin\/)?(?:ba|z)?sh[ \t]+-l?c[ \t]+"((?:[^"\\]|\\.)*)"$/
const ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/
const SIMPLE_PREFIX_WRAPPERS: ReadonlySet<string> = new Set([
  '&',
  'command',
  'exec',
  'nohup',
  'time'
])
const ORCA_BINARY =
  /^(?:(?:.*[/\\])?orca(?:\.(?:exe|cmd|bat))?|\$\{?ORCA_CLI_COMMAND(?::-[^}]*)?\}?)$/i
const HEREDOC_OR_QUOTE =
  /'[^']*'|"[^"]*"|<<(-?)[ \t]*(?:'([^'\n]+)'|"([^"\n]+)"|\\?([A-Za-z0-9_.-]+))/g
const POWERSHELL_TOOL_NAMES: ReadonlySet<string> = new Set(['powershell', 'pwsh'])
const WINDOWS_DRIVE_QUOTE = /[A-Za-z]:\\"/

/** Strips heredoc body lines so data inside `<<EOF ... EOF` is not parsed as shell commands. */
function stripHeredocBodies(script: string): string {
  if (!script.includes('<<') || !script.includes('\n')) {
    return script
  }
  const lines = script.split('\n')
  const kept: string[] = []
  const pending: { delimiter: string; stripTabs: boolean }[] = []
  for (const line of lines) {
    if (pending.length > 0) {
      const current = pending[0]!
      const candidate = (current.stripTabs ? line.replace(/^\t+/, '') : line).replace(/\r$/, '')
      if (candidate === current.delimiter) {
        pending.shift()
      }
      continue
    }
    kept.push(line)
    HEREDOC_OR_QUOTE.lastIndex = 0
    for (const match of line.matchAll(HEREDOC_OR_QUOTE)) {
      const delimiter = match[2] ?? match[3] ?? match[4]
      if (delimiter) {
        pending.push({ delimiter, stripTabs: match[1] === '-' })
      }
    }
  }
  return kept.join('\n')
}

function unwrapShellLine(raw: string): string {
  const single = SHELL_WRAPPER_SINGLE.exec(raw)
  if (single) {
    return single[1]!.replace(/'\\''/g, "'")
  }
  const dbl = SHELL_WRAPPER_DOUBLE.exec(raw)
  if (dbl) {
    return dbl[1]!.replace(/\\(["\\$`])/g, '$1')
  }
  return raw
}

/** Splits a shell script into unquoted command segments. */
function splitShellSegments(script: string, isPowerShell: boolean): string[] {
  const line = isPowerShell ? script : stripHeredocBodies(script)
  const segments: string[] = []
  let start = 0
  let quote: "'" | '"' | null = null
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!
    if (quote === "'") {
      if (ch === "'") {
        if (isPowerShell && line[i + 1] === "'") {
          i += 1
        } else {
          quote = null
        }
      }
      continue
    }
    if (isPowerShell) {
      if (ch === '`' && i + 1 < line.length) {
        i += 1
        continue
      }
      if (quote === '"') {
        if (ch === '"') {
          if (line[i + 1] === '"') {
            i += 1
          } else {
            quote = null
          }
        }
        continue
      }
    } else {
      if (ch === '\\' && i + 1 < line.length) {
        i += 1
        continue
      }
      if (quote === '"') {
        if (ch === '"') {
          quote = null
        }
        continue
      }
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      continue
    }
    if (ch === ';' || ch === '\n') {
      segments.push(line.slice(start, i))
      start = i + 1
    } else if (ch === '|') {
      segments.push(line.slice(start, i))
      if (line[i + 1] === '|') {
        i += 1
      }
      start = i + 1
    } else if (ch === '&' && line[i + 1] === '&') {
      segments.push(line.slice(start, i))
      i += 1
      start = i + 1
    } else if (
      ch === '&' &&
      line[i - 1] !== '>' &&
      line[i + 1] !== '>' &&
      line.slice(start, i).trim().length > 0
    ) {
      segments.push(line.slice(start, i))
      start = i + 1
    }
  }
  segments.push(line.slice(start))
  return segments
}

function shellWords(segment: string, isPowerShell: boolean): string[] {
  const words: string[] = []
  let current = ''
  let inWord = false
  let quote: "'" | '"' | null = null
  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i]!
    if (quote === "'") {
      if (ch === "'") {
        if (isPowerShell && segment[i + 1] === "'") {
          current += "'"
          i += 1
        } else {
          quote = null
        }
      } else {
        current += ch
      }
      continue
    }
    if (isPowerShell) {
      if (ch === '`' && i + 1 < segment.length) {
        current += segment[i + 1]!
        inWord = true
        i += 1
        continue
      }
      if (quote === '"') {
        if (ch === '"') {
          if (segment[i + 1] === '"') {
            current += '"'
            i += 1
          } else {
            quote = null
          }
        } else {
          current += ch
        }
        continue
      }
    } else {
      if (quote === '"') {
        if (ch === '\\' && (segment[i + 1] === '"' || segment[i + 1] === '\\')) {
          current += segment[i + 1]!
          i += 1
        } else if (ch === '"') {
          quote = null
        } else {
          current += ch
        }
        continue
      }
      if (ch === '\\' && i + 1 < segment.length) {
        current += segment[i + 1]!
        inWord = true
        i += 1
        continue
      }
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      inWord = true
      continue
    }
    if (/\s/.test(ch)) {
      if (inWord) {
        words.push(current)
        current = ''
        inWord = false
      }
      continue
    }
    current += ch
    inWord = true
  }
  if (inWord) {
    words.push(current)
  }
  return words
}

function segmentRunsBotReply(segment: string, isPowerShell: boolean): boolean {
  const words = shellWords(segment, isPowerShell)
  let index = 0
  while (index < words.length) {
    const word = words[index]!
    if (SIMPLE_PREFIX_WRAPPERS.has(word) || ENV_ASSIGNMENT.test(word)) {
      index += 1
      if (word === 'command') {
        while (index < words.length && /^-(?:p|-)$/.test(words[index]!)) {
          const flag = words[index]!
          index += 1
          if (flag === '--') {
            break
          }
        }
      }
      continue
    }
    if (word === 'env' || word === '/usr/bin/env') {
      index += 1
      while (index < words.length) {
        const arg = words[index]!
        if (arg === '--') {
          index += 1
          break
        }
        if (arg === '-u' || arg === '-C' || arg === '--unset' || arg === '--chdir') {
          index += 2
          continue
        }
        if (arg.startsWith('-') || ENV_ASSIGNMENT.test(arg)) {
          index += 1
          continue
        }
        break
      }
      continue
    }
    break
  }
  const binary = words[index]
  return (
    binary !== undefined &&
    ORCA_BINARY.test(binary) &&
    words[index + 1] === 'bot' &&
    words[index + 2] === 'reply'
  )
}

/** Whether a shell tool call executes `orca bot reply` (POSIX or PowerShell). */
export function isBotReplyCommand(body: AgentJournalToolCallItem): boolean {
  if (!isCommandToolName(body.name)) {
    return false
  }
  const command =
    typeof body.input === 'object' && body.input !== null && 'command' in body.input
      ? body.input.command
      : undefined
  const raw = typeof command === 'string' ? command.trim() : ''
  if (!raw || shellCommandOnlyReads(raw)) {
    return false
  }
  const lowerTool = body.name.trim().toLowerCase()
  const isPowerShell =
    POWERSHELL_TOOL_NAMES.has(lowerTool) || (lowerTool !== 'bash' && WINDOWS_DRIVE_QUOTE.test(raw))
  const line = isPowerShell ? raw : unwrapShellLine(raw)
  return splitShellSegments(line, isPowerShell).some((part) =>
    segmentRunsBotReply(part, isPowerShell)
  )
}
