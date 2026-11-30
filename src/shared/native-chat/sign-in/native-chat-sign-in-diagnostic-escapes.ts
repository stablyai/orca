const HEADER_ESCAPE_AFTER_N = /^[A-Za-z-]+\s*:/
const RAW_UNC_ROOT_AHEAD = /^[A-Za-z0-9._-]+\\(?![\\])/
const RAW_UNC_HOST_TAIL = /(?:^|[^A-Za-z0-9._:\\-])\\\\[A-Za-z0-9._-]+$/
const RAW_WINDOWS_USERS_TAIL = /[A-Za-z]:\\Users$/i

function isPreservedRawWindowsPathBackslash(
  input: string,
  index: number,
  next: string,
  out: string
): boolean {
  // Raw Windows drive root `c:\users\...` (`\u` is not a malformed JSON unicode escape).
  if (
    (next === 'u' || next === 'U') &&
    /[A-Za-z]:$/.test(out) &&
    /^users\\/i.test(input.slice(index + 1, index + 7))
  ) {
    return true
  }
  // Raw Windows home username `C:\Users\nathan`, `\ryan`, `\tom`, `\u0041lice` or UNC share `\\host\notes`,
  // unless followed by a genuine JSON-escaped credential header (`\nCookie:`, `\nAuthorization:`, etc.).
  if (next === 'n' && HEADER_ESCAPE_AFTER_N.test(input.slice(index + 2, index + 32))) {
    return false
  }
  return RAW_WINDOWS_USERS_TAIL.test(out) || RAW_UNC_HOST_TAIL.test(out)
}

/**
 * Single-pass linear JSON escape decoder that preserves raw Windows UNC roots (`\\host\share`) and
 * raw Windows home prefixes (`C:\Users\nathan`, `\ryan`, `\tom`, `\u0041lice`) while still
 * decoding JSON-escaped paths (`\\\\host\\share`, `C:\\Users\\nathan`) and `\nHeader:` boundaries.
 */
export function decodeJsonEscapesLinear(input: string): { text: string; malformed: boolean } {
  if (!input.includes('\\')) {
    return { text: input, malformed: false }
  }
  let out = ''
  let malformed = false
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i]!
    if (ch !== '\\' || i + 1 >= input.length) {
      out += ch
      continue
    }
    const next = input[i + 1]!
    if (
      next === '\\' &&
      (out.length === 0 || !/[A-Za-z0-9._:\\-]/.test(out.at(-1)!)) &&
      RAW_UNC_ROOT_AHEAD.test(input.slice(i + 2))
    ) {
      out += '\\\\'
      i += 1
      continue
    }
    if (
      (next === 'n' || next === 'r' || next === 't' || next === 'u' || next === 'U') &&
      isPreservedRawWindowsPathBackslash(input, i, next, out)
    ) {
      out += ch
      continue
    }
    if (next === 'n') {
      out += '\n'
      i += 1
    } else if (next === 'r') {
      out += '\r'
      i += 1
    } else if (next === 't') {
      out += '\t'
      i += 1
    } else if (next === '"' || next === '/' || next === '\\') {
      out += next
      i += 1
    } else if (next === 'u') {
      const hex = input.slice(i + 2, i + 6)
      if (/^[0-9a-fA-F]{4}$/.test(hex)) {
        out += String.fromCharCode(Number.parseInt(hex, 16))
        i += 5
      } else {
        malformed = true
        out += ch
      }
    } else {
      out += ch
    }
  }
  return { text: out, malformed }
}
