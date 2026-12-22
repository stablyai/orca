/**
 * Opt-in template that wraps terminal and agent launch commands, e.g.
 * devenv shell -- $CMD so the project environment owns the process.
 *
 * The command is substituted as-is (already shell-quoted by callers). Do not
 * re-quote: devenv shell -- $CMD must expand to multiple argv tokens.
 * When no placeholder is present, the template is treated as a prefix.
 */

export const SHELL_COMMAND_WRAPPER_PLACEHOLDERS = ['$COMMAND', '$CMD', '{command}'] as const

export type ShellCommandWrapperPlaceholder = (typeof SHELL_COMMAND_WRAPPER_PLACEHOLDERS)[number]

export function normalizeShellCommandWrapper(
  wrapper: string | null | undefined
): string | undefined {
  const trimmed = wrapper?.trim()
  return trimmed ? trimmed : undefined
}

function backtickEnd(source: string, start: number): number {
  for (let index = start + 1; index < source.length; index += 1) {
    if (source[index] === '\\') {
      index += 1
    } else if (source[index] === String.fromCharCode(96)) {
      return index + 1
    }
  }
  return source.length
}

function shellExpansionEnd(source: string, start: number): number {
  const first = source[start + 1]
  if (first !== '(' && first !== '{') {
    return start + 1
  }

  const closers: (')' | '}')[] = [first === '(' ? ')' : '}']
  let quote: "'" | '"' | null = null
  let escaped = false
  for (let index = start + 2; index < source.length; index += 1) {
    const char = source[index]
    const next = source[index + 1]
    if (escaped) {
      escaped = false
    } else if (quote === "'") {
      if (char === "'") {
        quote = null
      }
    } else if (quote === '"') {
      if (char === '\\') {
        escaped = true
      } else if (char === '"') {
        quote = null
      } else if (char === '$' && (next === '(' || next === '{')) {
        closers.push(next === '(' ? ')' : '}')
        index += 1
      }
    } else if (char === '\\') {
      escaped = true
    } else if (char === "'") {
      quote = "'"
    } else if (char === '"') {
      quote = '"'
    } else if (char === '$' && (next === '(' || next === '{')) {
      closers.push(next === '(' ? ')' : '}')
      index += 1
    } else if (closers.at(-1) === ')' && char === '(') {
      closers.push(')')
    } else if (char === closers.at(-1)) {
      closers.pop()
      if (closers.length === 0) {
        return index + 1
      }
    } else if (char === String.fromCharCode(96)) {
      index = backtickEnd(source, index) - 1
    }
  }
  return source.length
}

function leadingEnvironmentAssignments(
  command: string
): { assignments: string; command: string } | null {
  const assignment = /^[A-Za-z_][A-Za-z0-9_]*=/
  const assignments: string[] = []
  const backtick = String.fromCharCode(96)
  let index = 0

  while (index < command.length) {
    while (/\s/.test(command[index] ?? '')) {
      index += 1
    }
    if (index >= command.length) {
      return null
    }

    const start = index
    let quote: string | null = null
    let escaped = false
    for (; index < command.length; index += 1) {
      const char = command[index]
      const next = command[index + 1]
      if (escaped) {
        escaped = false
      } else if (quote === "'") {
        if (char === "'") {
          quote = null
        }
      } else if (quote === backtick) {
        if (char === '\\') {
          escaped = true
        } else if (char === backtick) {
          quote = null
        }
      } else if (quote === '"') {
        if (char === '\\') {
          escaped = true
        } else if (char === '"') {
          quote = null
        } else if (char === '$' && (next === '(' || next === '{')) {
          index = shellExpansionEnd(command, index) - 1
        } else if (char === backtick) {
          index = backtickEnd(command, index) - 1
        }
      } else if (char === '\\') {
        escaped = true
      } else if (char === "'") {
        quote = "'"
      } else if (char === '"') {
        quote = '"'
      } else if (char === backtick) {
        quote = backtick
      } else if (char === '$' && (next === '(' || next === '{')) {
        index = shellExpansionEnd(command, index) - 1
      } else if (/\s/.test(char ?? '')) {
        break
      }
    }

    const word = command.slice(start, index)
    if (!assignment.test(word)) {
      return assignments.length
        ? { assignments: assignments.join(' '), command: command.slice(start) }
        : null
    }
    assignments.push(word)
  }
  return null
}

/**
 * Returns the wrapped command line, or the original command when the wrapper
 * is unset/blank or the command itself is blank.
 */
export function applyShellCommandWrapper(
  wrapper: string | null | undefined,
  command: string | null | undefined
): string {
  const normalizedCommand = command?.trim() ?? ''
  if (!normalizedCommand) {
    return command?.trim() === '' ? '' : (command ?? '')
  }
  const normalizedWrapper = normalizeShellCommandWrapper(wrapper)
  if (!normalizedWrapper) {
    return normalizedCommand
  }

  const leadingAssignments = leadingEnvironmentAssignments(normalizedCommand)
  const commandForWrapper = leadingAssignments?.command ?? normalizedCommand
  const hasPlaceholder = SHELL_COMMAND_WRAPPER_PLACEHOLDERS.some((placeholder) =>
    normalizedWrapper.includes(placeholder)
  )
  // Keep leading assignments on the wrapper process so its children inherit the shell-expanded values.
  const wrappedCommand = hasPlaceholder
    ? normalizedWrapper.replace(/\$COMMAND|\$CMD|\{command\}/g, () => commandForWrapper)
    : `${normalizedWrapper} ${commandForWrapper}`

  return leadingAssignments ? `${leadingAssignments.assignments} ${wrappedCommand}` : wrappedCommand
}
