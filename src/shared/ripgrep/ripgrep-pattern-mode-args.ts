// Why: --crlf lets $ match before CRLF and stops . from matching the CR of CRLF, but the default engine rejects a CR (\r, or \x, \u or \U of 0x0D) and PCRE2's CRLF mode
// never matches $ between CR and LF (\cM, octal \015 or \o{15}, \N{U+000D}); it also changes \z and (?-m) on LF files.
// An escape follows an odd run of backslashes, and (?x) allows whitespace inside it.
const CRLF_INCOMPATIBLE_REGEX =
  /\r|\(\s*\?[\w\s]*-[\w\s]*m|(?<!\\)(?:\\\\)*\\(?:[rz]|c\s*m|0*15(?!\d)|o\s*\{[\s0]*15\s*\}|(?:[xu]\s*\{|N\s*\{\s*U\+)[\s0]*d\s*\}|(?:x\s*0|u(?:\s*0){3}|u(?:\s*0){7})\s*d)/i

export function ripgrepPatternModeArgs(query: string, useRegex: boolean | undefined): string[] {
  if (!useRegex) {
    return ['--fixed-strings']
  }
  const crlf = /[$.]/.test(query) && !CRLF_INCOMPATIBLE_REGEX.test(query)
  // Why: auto picks PCRE2 only when the default engine rejects the regex (look-around, backrefs).
  return ['--engine', 'auto', ...(crlf ? ['--crlf'] : [])]
}
