const LSOF_ESCAPES: Record<string, string> = {
  '\\': '\\',
  b: '\b',
  f: '\f',
  n: '\n',
  r: '\r',
  t: '\t'
}

// One left-to-right pass, so a literal `\x41`, which lsof prints as `\\x41`, stays literal.
const LSOF_ESCAPE_PATTERN = /\\([\\bfnrt])|(?:\\x[0-9a-fA-F]{2})+/g
// ignoreBOM: a run can start with U+FEFF, which is part of the name, not a byte order mark.
const utf8Decoder = new TextDecoder('utf-8', { ignoreBOM: true })

/** `\xe2\x80\x8d` holds the UTF-8 bytes of one or more characters. */
function decodeHexBytes(run: string): string {
  const bytes = run.slice(2).split('\\x')
  return utf8Decoder.decode(Uint8Array.from(bytes, (byte) => Number.parseInt(byte, 16)))
}

/**
 * lsof prints `\` as `\\`, \b \f \n \r \t as C escapes (safepup), and each byte of a character that
 * iswprint rejects as `\xNN`. Under en_US.UTF-8 that still covers ZWJ and ZWNJ (emoji sequences,
 * Persian, Sinhala), the soft hyphen and emoji newer than macOS's tables. Undo these to get the path.
 */
export function unescapeLsofName(name: string): string {
  return name.includes('\\')
    ? name.replace(LSOF_ESCAPE_PATTERN, (run: string, escape?: string) =>
        escape ? LSOF_ESCAPES[escape] : decodeHexBytes(run)
      )
    : name
}
