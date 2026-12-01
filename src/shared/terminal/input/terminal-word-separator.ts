// xterm's default `wordSeparator`; desktop leaves the option unset unless the user customizes it.
export const TERMINAL_DEFAULT_WORD_SEPARATOR = ' ()[]{}\',"`'

/** Renders a stored separator set for the settings field: control characters
 *  become visible escapes, so a tab cannot hide in the input. */
export function formatTerminalWordSeparatorForEditing(value: string): string {
  return value.replaceAll('\\', '\\\\').replaceAll('\t', '\\t').replaceAll('\n', '\\n')
}

/** Parses the settings field back: `\t`, `\n` and `\\` become the characters
 *  they name. Without this, typing `\t` made `\` and the letter `t` word
 *  separators, silently breaking double-click selection on words containing t. */
export function parseTerminalWordSeparatorDraft(draft: string): string {
  let parsed = ''
  for (let index = 0; index < draft.length; index += 1) {
    const char = draft[index]
    if (char === '\\' && index + 1 < draft.length) {
      const next = draft[index + 1]
      if (next === 't') {
        parsed += '\t'
        index += 1
        continue
      }
      if (next === 'n') {
        parsed += '\n'
        index += 1
        continue
      }
      if (next === '\\') {
        parsed += '\\'
        index += 1
        continue
      }
    }
    parsed += char
  }
  return parsed
}

/** `separators` is xterm's `wordSeparator` option: the user's Word Separator setting, or the default. */
export function isTerminalWordSeparator(
  chars: string,
  separators = TERMINAL_DEFAULT_WORD_SEPARATOR
): boolean {
  return separators.includes(chars)
}
