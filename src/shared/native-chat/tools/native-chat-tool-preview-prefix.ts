export const MAX_TOOL_PREVIEW_LENGTH = 80
const SHORT_INPUT_LENGTH = 160

// One extra normalized code unit proves truncation and inequality with an 80-unit label.
export function collapsedToolInputPrefix(input: string): string {
  if (input.length <= SHORT_INPUT_LENGTH) {
    return input.replace(/\s+/g, ' ').trim()
  }
  let collapsed = ''
  let pendingSpace = false
  const whitespace = /\s+/y
  for (let index = 0; index < input.length;) {
    whitespace.lastIndex = index
    if (whitespace.test(input)) {
      index = whitespace.lastIndex
      pendingSpace = collapsed.length > 0
      continue
    }
    if (pendingSpace) {
      collapsed += ' '
      pendingSpace = false
    }
    collapsed += input[index++]
    if (collapsed.length > MAX_TOOL_PREVIEW_LENGTH) {
      return collapsed
    }
  }
  return collapsed
}

/** Strip login-shell wrappers only when the entire remainder is one quoted shell word. Pipelines/unpaired quotes stay literal.
 * Run before clipping: the closing quote proves the wrapper and would be lost from a bounded prefix. */
const LOGIN_SHELL_PREFIX =
  /^\s*(?:((?:[a-zA-Z]:[\\/]|\\\\(?:\?\\[a-zA-Z]:\\)?)(?:[^:'"\r\n|;&<>$`]|\$(?=[\\/]))*[\\/])|(?:\\[ \t]?|[^\s'"\\|;&<>$`(){}])*[\\/])?(?:ba|z|k|da|fi)?sh(\.exe)?\s+-[a-zA-Z]*c\s+(?=['"])/
const DOUBLE_QUOTED_RUN = /[^"\\]+/y
const DOUBLE_QUOTE_ESCAPABLE = '$`"\\\n'
// Characters a POSIX argv join leaves bare; anything else bare is shell syntax, not a word.
const PLAIN_WORD_CHAR = /[\w@%+=:,./\]-]/

export function unwrapLoginShellCommand(command: string): string {
  const prefix = LOGIN_SHELL_PREFIX.exec(command)
  if (!prefix) {
    return command
  }
  // Only a Windows executable can have a bare space here. Keep launchers and their arguments.
  const directory = prefix[1]
  if (
    directory &&
    /[^\\]\s/.test(directory) &&
    (!prefix[2] || /\.(?:exe|cmd|bat|com)\s|\s(?:[\\/.~]|-\S|[\w=]+\s\w)/i.test(directory))
  ) {
    return command
  }
  const words = posixShellWords(command.slice(prefix[0].length).trimEnd())
  return words?.length === 1 ? words[0]! : command
}

const POWERSHELL_LAUNCH =
  /^[ \t]*(?:"([^"\r\n]+)"|'([^'\r\n]+)'|([^\s"'|;&<>]+))[ \t]+(?:-(?:NoLogo|NoProfile|NonInteractive)[ \t]+)*-(?:Command|c)[ \t]+/i
const POWERSHELL_PROGRAM = /(?:^|[\\/])(?:pwsh|powershell)(?:\.exe)?$/i

/** Codex joins the Windows launcher and its single script argument using POSIX quoting. */
export function unwrapPowerShellCommand(command: string): string {
  const launch = POWERSHELL_LAUNCH.exec(command)
  if (!launch || !POWERSHELL_PROGRAM.test(launch[1] ?? launch[2] ?? launch[3]!)) {
    return command
  }
  const script = command.slice(launch[0].length).trimEnd()
  // A bare Windows path uses backslashes as separators, not POSIX escapes.
  if (!/^['"]/.test(script) && script.includes('\\')) {
    return command
  }
  const words = posixShellWords(script)
  return words?.length === 1 && words[0]?.trim() && !words[0].startsWith('-') ? words[0] : command
}

/** The words of a POSIX-quoted argv, as agents join it: split at bare whitespace, with each word's
 *  pieces undone and joined, since joins switch quote styles mid-word (`"a'b"'$'`). Null for text
 *  that is more than a quoted argv, such as a pipeline or an unpaired quote. */
export function posixShellWords(text: string): string[] | null {
  const words: string[] = []
  let word: string | null = null
  let index = 0
  while (index < text.length) {
    const char = text[index]!
    if (char === ' ' || char === '\t') {
      if (word !== null) {
        words.push(word)
      }
      word = null
      index += 1
      continue
    }
    word ??= ''
    if (char === "'") {
      const end = text.indexOf("'", index + 1)
      if (end === -1) {
        return null
      }
      word += text.slice(index + 1, end)
      index = end + 1
    } else if (char === '"') {
      index += 1
      for (;;) {
        DOUBLE_QUOTED_RUN.lastIndex = index
        if (DOUBLE_QUOTED_RUN.test(text)) {
          word += text.slice(index, DOUBLE_QUOTED_RUN.lastIndex)
          index = DOUBLE_QUOTED_RUN.lastIndex
        }
        if (index >= text.length) {
          return null
        }
        if (text[index] === '"') {
          index += 1
          break
        }
        const next = text[index + 1]
        if (next !== undefined && DOUBLE_QUOTE_ESCAPABLE.includes(next)) {
          // A backslash-newline inside double quotes is a line continuation.
          word += next === '\n' ? '' : next
          index += 2
        } else {
          word += '\\'
          index += 1
        }
      }
    } else if (char === '\\' && index + 1 < text.length) {
      word += text[index + 1] === '\n' ? '' : text[index + 1]
      index += 2
    } else if (PLAIN_WORD_CHAR.test(char)) {
      word += char
      index += 1
    } else {
      return null
    }
  }
  if (word !== null) {
    words.push(word)
  }
  return words
}
