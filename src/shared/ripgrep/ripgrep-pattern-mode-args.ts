// Why: --crlf lets $ match before CRLF, but rejects \r (also as \x, \u or \U escapes) and changes \z and (?-m) on LF files.
const CRLF_INCOMPATIBLE_REGEX = /\r|\\[rxuz]|\(\s*\?\w*-/i

export function ripgrepPatternModeArgs(query: string, useRegex: boolean | undefined): string[] {
  if (!useRegex) {
    return ['--fixed-strings']
  }
  return query.includes('$') && !CRLF_INCOMPATIBLE_REGEX.test(query) ? ['--crlf'] : []
}
