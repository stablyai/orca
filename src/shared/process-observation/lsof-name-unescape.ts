const LSOF_ESCAPES: Record<string, string> = {
  '\\': '\\',
  b: '\b',
  f: '\f',
  n: '\n',
  r: '\r',
  t: '\t'
}

/** lsof prints `\` as `\\` and \b \f \n \r \t as C escapes (safepup); undo those to get the real path. */
export function unescapeLsofName(name: string): string {
  return name.includes('\\')
    ? name.replace(/\\([\\bfnrt])/g, (_, c: string) => LSOF_ESCAPES[c])
    : name
}
