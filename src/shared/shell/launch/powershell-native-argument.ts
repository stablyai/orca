// Why: PowerShell also opens and ends single-quoted strings at typographic single quotes.
export const POWERSHELL_TYPOGRAPHIC_SINGLE_QUOTES = '\u2018\u2019\u201A\u201B'
const SINGLE_QUOTES = new RegExp(`['${POWERSHELL_TYPOGRAPHIC_SINGLE_QUOTES}]`, 'g')

export function quotePowerShellLiteral(value: string): string {
  if (/[\r\n\t]/.test(value)) {
    return quotePowerShellEscapedDoubleQuotedLiteral(value)
  }
  return `'${value.replace(SINGLE_QUOTES, '$&$&')}'`
}

const DOUBLE_QUOTED_ESCAPES: Record<string, string> = {
  '"': '""',
  '\r': '`r',
  '\n': '`n',
  '\t': '`t'
}

/** Raw CR/LF submit PowerShell input (stranding 5.1 at >>) and raw TAB triggers completion. Backtick escapes keep one
 * physical line without raw control bytes while preserving CR/LF/TAB identically across PowerShell 5.1 and 7+.
 * A doubled `"` reads the same in PowerShell and keeps cmd.exe's quote parity, so cmd operators stay quoted there. */
export function quotePowerShellEscapedDoubleQuotedLiteral(value: string): string {
  const escaped = value.replace(
    /[`$"\u201C\u201D\u201E\r\n\t]/g,
    (char) => DOUBLE_QUOTED_ESCAPES[char] ?? `\`${char}`
  )
  return `"${escaped}"`
}

/** Self-quotes `variable` for native passing that keeps raw quotes (5.1 legacy, cmd/batch): doubles quotes and the
 * backslashes before them or the synthesized closing quote. */
export function selfQuotePowerShellNativeArgExpression(variable: string): string {
  return String.raw`'"' + ((${variable} -replace '(\\*)"', '$1$1""') -replace '(\\+)\z', '$1$1') + '"'`
}

/** Backslash-escapes quotes in `variable` for pwsh 6-7.2 legacy passing, which quotes spaced args itself. */
export function escapePowerShellNativeArgQuotesExpression(variable: string): string {
  return String.raw`${variable} -replace '(\\*)"', '$1$1\"'`
}

/** Runtime PowerShell mode decides argv escaping: 5.1/pre-7.3 legacy modes drop empty args and embedded quotes, while newer modes escape them.
 * For cmd/naive quote counting, double quotes; backslash-quote changes cmd parity
 * and could expose a later & as an operator. Quote cmd metacharacters/separators on .bat/.cmd shims so cmd.exe cannot split or redirect unspaced args. */
export function getPowerShellEscapeNativeArgsFunction(): string {
  return `function Global:__OrcaEscapeNativeArgs([string]$p, [object[]]$a) {
    Set-StrictMode -Off
    $m = $PSNativeCommandArgumentPassing
    $c = $p -match '\\.(bat|cmd)$'
    if ($m -eq 'Standard' -or ($m -eq 'Windows' -and -not $c)) { return $a }
    $q = $c -or $PSVersionTable.PSVersion.Major -lt 6
    $r = if ($c) { '["\\\\&|<>^(),;=]' } else { '["\\\\]' }
    foreach ($x in $a) {
        if ($x -isnot [string]) { $x }
        elseif ($x -eq '') { '""' }
        elseif ($x -notmatch $r) { $x }
        elseif ($q) { ${selfQuotePowerShellNativeArgExpression('$x')} }
        else { ${escapePowerShellNativeArgQuotesExpression('$x')} }
    }
}`
}

export function quotePowerShellNativeArgument(value: string): string {
  // PowerShell 5.1 drops unescaped embedded quotes when constructing native argv (e.g. wsl.exe).
  return quotePowerShellLiteral(value.replace(/(?<!\\)(\\*)"/g, '$1$1\\"'))
}
