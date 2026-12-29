import { WINDOWS_ROUTE_GROUP } from './markdown-spaced-file-destination'

// A line can hold many paths, so each reads only this far ahead, and this far back for its root.
export const MAX_WINDOWS_PATH_LENGTH = 512
export const MAX_WINDOWS_PATH_ROOT_LENGTH = 64

// Names stop at spaces, at what Windows forbids in them, and at what Markdown reads: brackets, backticks, `&lt;`, `~~`, `$math$`.
const CHAR =
  '(?:[^\\s\\\\/:*?"<>|`[\\]&~$]|&(?!#?\\w+;)|~(?!~)|\\$(?![^\\s$](?:[^$\\n]*[^\\s$])?\\$))'
// Chinese and Japanese put no space after a path; `，` `（` `—` `→` can end it just as a space does.
const BREAK = '(?: |(?![\\x00-\\x7f])[\\p{Po}\\p{Ps}\\p{Pd}\\p{S}])'
// A name can also start with a glob, a `[slug]` or a `<user>` placeholder.
const NAME = `(?:\\*+|\\[+${CHAR}+\\]+|<[^<>\\\\/\\n]+>)?(?:(?!${BREAK})${CHAR})*`
// A doubled backslash is one the author already escaped; `\|` is a pipe inside a table cell, `\(x\)` is math.
const SEPARATOR = '(?:\\\\(?![\\\\|]|\\(.*\\\\\\))|/)'
// A later escaped filename like `a\(1\).png` doesn't make `\(auth)/` an escape.
const DESTINATION_SEPARATOR = String.raw`(?!\\\)(?:\\|\.\w))(?=(?<!\([^()\\/]*)${WINDOWS_ROUTE_GROUP.source}|${SEPARATOR})[\\/]`
// Never a word of `_emphasis_`: that is Markdown's.
const WORD = `(?!\\(?_)(?:(?!${BREAK})${CHAR})+`

// The last name has no backslash left to keep, so only the marks it starts with are the path's; `**` after a folder closes bold.
const KEPT = /^.*\\(?:\*(?!\*(?!\*))|[!-/:-@[-`{-~]+(?=[^\s!-/:-@[-`{-~]))?/u

const RELATIVE_PATH_ESCAPE = /\\[_.]/
// Require two separators and a filename extension so snake\_case stays a Markdown escape.
const RELATIVE_FILE = /^(?:\\[\p{L}\p{N}_.-]+){2,}\.[\p{L}\p{N}]+/u
const RELATIVE_NAME =
  /^(?:\.?[\p{L}\p{N}][\p{L}\p{N}_.-]*|(__?)[\p{L}\p{N}][\p{L}\p{N}_.-]*(?<!_)\1)$/u
const RELATIVE_ROOT =
  /(?:^|[[\s"'(*~])(?:\.{1,2}\/)*[\p{L}\p{N}][\p{L}\p{N}_.-]*(?:\/[\p{L}\p{N}][\p{L}\p{N}_.-]*)*$/u

export function isRelativeWindowsName(name: string): boolean {
  return RELATIVE_NAME.test(name)
}

export function startsRelativeWindowsPath(before: string): boolean {
  return RELATIVE_ROOT.test(before)
}

// `(x86)` is part of the name in `%ProgramFiles(x86)%`.
const DRIVE_OR_VARIABLE_ROOT = /(?:^|[^A-Za-z0-9%\\])(?:[A-Za-z]:|%\w+(?:\([Xx]86\))?%)$/

function pathPatterns(words: string, segmentStart: string, separator: string) {
  // `C:\Users\Ann Lee\.codex`: spaces stay inside when the words after them lead to another separator, not to `3\.50`.
  const spaced = `(?:(?<![_*][.,;:!?)\\]}'"]*)${BREAK}+${WORD})${words}(?=\\\\(?:${segmentStart}|\\.[A-Za-z_]))`
  const names = `\\\\(?=[^\\s\\\\|])${NAME}(?:(?:${separator}|${spaced})${NAME})*`
  return {
    share: new RegExp(`^\\\\\\\\[A-Za-z0-9][\\w.$-]*(?=\\\\[A-Za-z0-9])${names}`, 'u'),
    rooted: [
      { root: DRIVE_OR_VARIABLE_ROOT, path: new RegExp(`^${names}`, 'u') },
      // `~\$5`, `.\*` and `$MY\_VAR` are escapes, so from these a path has to go on with a plain name.
      {
        root: /(?:^|[^A-Za-z0-9.~\\])(?:~|\.{1,2})$/,
        path: new RegExp(`^(?=\\\\[\\w.])${names}`, 'u')
      },
      { root: /\$(?:env:)?[A-Za-z_]\w*$/i, path: new RegExp(`^(?=\\\\[A-Za-z0-9.])${names}`, 'u') }
    ]
  }
}

// Only a few words, as a sentence can go on after its path; a link destination is all path.
const IN_PROSE = pathPatterns('{1,4}', '[A-Za-z0-9]', SEPARATOR)
const IN_DESTINATION = pathPatterns('+', '\\w', SEPARATOR)
const IN_ROUTE = pathPatterns('+', '[\\w(]', DESTINATION_SEPARATOR)

function pathAfterRoot(before: string, { rooted } = IN_PROSE): RegExp | undefined {
  return rooted.find(({ root }) => root.test(before))?.path
}

/** False for most backslashes, which can start only a `\\server\share` path. */
export function endsAtWindowsPathRoot(before: string): boolean {
  return pathAfterRoot(before) !== undefined
}

/** How much to keep literal from the first backslash of a rooted path or a relative file with dot-prefixed or underscored names. */
export function windowsPathLength(before: string, text: string, inDestination = false): number {
  const patterns = !inDestination
    ? IN_PROSE
    : /[a-z]:$/i.test(before) && WINDOWS_ROUTE_GROUP.test(text)
      ? IN_ROUTE
      : IN_DESTINATION
  const path = (pathAfterRoot(before, patterns) ?? patterns.share).exec(text)?.[0] ?? ''
  if (!path && RELATIVE_PATH_ESCAPE.test(text) && startsRelativeWindowsPath(before)) {
    const file = RELATIVE_FILE.exec(text)?.[0]
    if (file && RELATIVE_PATH_ESCAPE.test(file)) {
      const names = file.slice(1, file.lastIndexOf('.')).split('\\')
      // Only dots after every backslash is more likely escaped text: `v1\.2\.3-beta.1`.
      const hasPlainName = names.some((name) => !name.startsWith('.'))
      return hasPlainName && names.every(isRelativeWindowsName) ? file.length : 0
    }
  }
  return KEPT.exec(path)?.[0].length ?? 0
}
