/**
 * Opt-in template that wraps terminal/agent launch commands, e.g.
 * `devenv shell -- $CMD` so the project environment owns the process.
 *
 * Placeholders (checked longest-first so `$COMMAND` is not split by `$CMD`):
 * - `$CMD` (issue #10542)
 * - `$COMMAND`
 * - `{command}`
 *
 * The command is substituted as-is (already shell-quoted by callers). Do not
 * re-quote: `devenv shell -- $CMD` must expand to multiple argv tokens.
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

function hasLeadingEnvironmentAssignments(command: string): boolean {
  const assignment = /^[A-Za-z_][A-Za-z0-9_]*=/
  let index = 0
  let foundAssignment = false

  while (index < command.length) {
    while (/\s/.test(command[index] ?? '')) {
      index += 1
    }
    if (index >= command.length) {
      return false
    }

    const start = index
    let quote: "'" | '"' | '`' | null = null
    let escaped = false
    let commandSubstitutionDepth = 0
    for (; index < command.length; index += 1) {
      const char = command[index]
      const next = command[index + 1]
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
        }
      } else if (quote === '`') {
        if (char === '\\') {
          escaped = true
        } else if (char === '`') {
          quote = null
        }
      } else if (char === '\\') {
        escaped = true
      } else if (char === "'" || char === '"' || char === '`') {
        quote = char
      } else if (char === '$' && next === '(') {
        commandSubstitutionDepth += 1
        index += 1
      } else if (char === ')' && commandSubstitutionDepth > 0) {
        commandSubstitutionDepth -= 1
      } else if (/\s/.test(char) && commandSubstitutionDepth === 0) {
        break
      }
    }

    const word = command.slice(start, index)
    if (foundAssignment && !assignment.test(word)) {
      return word.length > 0
    }
    if (!assignment.test(word)) {
      return false
    }
    foundAssignment = true
  }

  return false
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
  const commandForWrapper = hasLeadingEnvironmentAssignments(normalizedCommand)
    ? `env ${normalizedCommand}`
    : normalizedCommand

  // Why: replace every variant in one pass so mixed templates work without processing inserted command text.
  if (
    SHELL_COMMAND_WRAPPER_PLACEHOLDERS.some((placeholder) =>
      normalizedWrapper.includes(placeholder)
    )
  ) {
    // Why: match only the original template so placeholder-like text inside a command stays literal.
    return normalizedWrapper.replace(/\$COMMAND|\$CMD|\{command\}/g, () => commandForWrapper)
  }

  return `${normalizedWrapper} ${commandForWrapper}`
}
