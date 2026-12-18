// Why: --crlf lets $ match before CRLF, but rejects a CR (\r or a \x, \u or \U escape of 0x0D) and changes \z and (?-m) on LF files.
// An escape follows an odd run of backslashes, and (?x) allows whitespace inside it.
const CRLF_INCOMPATIBLE_REGEX =
  /\r|\(\s*\?[\w\s]*-[\w\s]*m|(?<!\\)(?:\\\\)*\\(?:[rz]|[xu]\s*\{[\s0]*d\s*\}|(?:x\s*0|u(?:\s*0){3}|u(?:\s*0){7})\s*d)/i

export function ripgrepPatternModeArgs(query: string, useRegex: boolean | undefined): string[] {
  if (!useRegex) {
    return ['--fixed-strings']
  }
  return query.includes('$') && !CRLF_INCOMPATIBLE_REGEX.test(query) ? ['--crlf'] : []
}
