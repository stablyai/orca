export function escapeTerminalControlCharacters(value: string, escapeLineBreaks = false): string {
  const text = escapeLineBreaks ? value : value.replaceAll('\r\n', '\n')
  return [...text]
    .map((character) => {
      const code = character.charCodeAt(0)
      if (
        (!escapeLineBreaks && (character === '\n' || character === '\t')) ||
        (code >= 0x20 && code < 0x7f) ||
        code > 0x9f
      ) {
        return character
      }
      return `\\x${code.toString(16).padStart(2, '0')}`
    })
    .join('')
}
