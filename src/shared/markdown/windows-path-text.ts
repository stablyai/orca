// A line can hold many paths, so each reads only this far ahead, and this far back for its root.
export const MAX_WINDOWS_PATH_LENGTH = 512
export const MAX_WINDOWS_PATH_ROOT_LENGTH = 64

// Names stop at spaces, at what Windows forbids in them, and at what Markdown reads: brackets, backticks, `&lt;`.
const CHAR = '(?:[^\\s\\\\/:*?"<>|`[\\]&]|&(?!#?\\w+;))'
// A name can also start with a glob, a `[slug]` or a `<user>` placeholder.
const NAME = `(?:\\*+|\\[+${CHAR}+\\]+|<[^<>\\\\/\\n]+>)?${CHAR}*`
// A doubled backslash is one the author already escaped; `\|` is a pipe inside a table cell.
const SEPARATOR = '(?:\\\\(?![\\\\|])|/)'
// Punctuation that can follow a closing `_`, `*` or `~~`.
const CLOSERS = '[.,;:!?)\\]}\'"]*'
// Never a word of `$math$` or `_emphasis_`: those are Markdown's.
const WORD = `(?!\\(?[_~])(?:(?!\\$)${CHAR})+`
// `C:\Users\Ann Lee\.codex`: a space stays inside when the few words after it lead to another separator.
const SPACE = `(?<![_~*]${CLOSERS}) (?=${WORD}(?: ${WORD}){0,3}\\\\[A-Za-z0-9.])`
const NAMES = `\\\\(?=[^\\s\\\\|])${NAME}(?:(?:${SEPARATOR}|${SPACE})${NAME})*`

const CLOSING_MARKS = new RegExp(`(?:_+|\\*+|~~+)${CLOSERS}$`)

const SHARE = new RegExp(`^\\\\\\\\[A-Za-z0-9][\\w.$-]*(?=\\\\[A-Za-z0-9])${NAMES}`)
const ROOTED = [
  { root: /(?:^|[^A-Za-z0-9%\\])(?:[A-Za-z]:|%\w+%)$/, path: new RegExp(`^${NAMES}`) },
  // `~\$5`, `.\*` and `$MY\_VAR` are escapes, so from these a path has to go on with a plain name.
  { root: /(?:^|[^A-Za-z0-9.~\\])(?:~|\.{1,2})$/, path: new RegExp(`^(?=\\\\[\\w.])${NAMES}`) },
  { root: /\$(?:env:)?[A-Za-z_]\w*$/i, path: new RegExp(`^(?=\\\\[A-Za-z0-9.])${NAMES}`) }
]

function pathAfterRoot(before: string): RegExp | undefined {
  return ROOTED.find(({ root }) => root.test(before))?.path
}

/** False for most backslashes, which can start only a `\\server\share` path. */
export function endsAtWindowsPathRoot(before: string): boolean {
  return pathAfterRoot(before) !== undefined
}

/**
 * How much of `text`, which starts at a backslash, belongs to a Windows path: one that `before`
 * starts with a drive, `%VARIABLE%`, `$HOME`, `~` or `.`, or a `\\server\share` path. 0 for no path.
 */
export function windowsPathLength(before: string, text: string): number {
  const path = (pathAfterRoot(before) ?? SHARE).exec(text)?.[0] ?? ''
  // Marks that close around the path are Markdown's: `_C:\app\.env_`, `~~C:\app\.env~~`, `**C:\app\**`.
  return path.replace(CLOSING_MARKS, '').length
}
