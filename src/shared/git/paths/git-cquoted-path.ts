// ignoreBOM: a run can start with U+FEFF, which is part of the path, not a byte order mark.
const utf8Decoder = new TextDecoder('utf-8', { ignoreBOM: true })

function isOctal(char: string | undefined): boolean {
  return char !== undefined && char >= '0' && char <= '7'
}

export function decodeGitCQuotedPath(value: string): string {
  if (value.length < 2 || value[0] !== '"' || value.at(-1) !== '"') {
    return value
  }

  const closingQuote = value.length - 1
  let decoded = ''
  for (let index = 1; index < closingQuote; index += 1) {
    if (value[index] !== '\\') {
      const backslash = value.indexOf('\\', index)
      const spanEnd = backslash === -1 ? closingQuote : backslash
      decoded += value.slice(index, spanEnd)
      index = spanEnd - 1
      continue
    }

    index += 1
    const escaped = value[index]
    switch (escaped) {
      case 'a':
        decoded += '\u0007'
        break
      case 'b':
        decoded += '\b'
        break
      case 'f':
        decoded += '\f'
        break
      case 'n':
        decoded += '\n'
        break
      case 'r':
        decoded += '\r'
        break
      case 't':
        decoded += '\t'
        break
      case 'v':
        decoded += '\v'
        break
      case '\\':
      case '"':
        decoded += escaped
        break
      default:
        if (isOctal(escaped)) {
          const bytes: number[] = []
          let octalStart = index
          while (octalStart < closingQuote) {
            let octal = value.charCodeAt(octalStart) - 48
            let octalEnd = octalStart
            while (
              octalEnd + 1 < closingQuote &&
              octalEnd - octalStart < 2 &&
              isOctal(value[octalEnd + 1])
            ) {
              octalEnd += 1
              octal = octal * 8 + value.charCodeAt(octalEnd) - 48
            }
            bytes.push(octal)
            index = octalEnd
            if (value[index + 1] !== '\\' || !isOctal(value[index + 2])) {
              break
            }
            octalStart = index + 2
          }
          // Git octal-escapes adjacent UTF-8 bytes; per-byte character decoding corrupts localized lock reasons.
          decoded += utf8Decoder.decode(Uint8Array.from(bytes))
        } else {
          decoded += escaped
        }
        break
    }
  }

  return decoded
}
