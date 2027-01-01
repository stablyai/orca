import { hasKnownSecrets, replaceMergedSpans, type RedactionSpan } from './known-secret-redaction'

// Server-bound diagnostic bundles strip local filesystem paths (usernames, workspaces, repo names)
// while local trace files retain them for self-debugging.

const SERVER_PATH_KEY_EXACT = new Set([
  'cwd',
  'workdir',
  'working_dir',
  'working_directory',
  'worktree_root',
  'repo_root',
  'project_root',
  'task_folder_root',
  'workspace_root',
  'home_dir',
  'homedir',
  // `<runtime>::<git common dir>`
  'repo.maintenance_key'
])

const SERVER_PATH_KEY_SUFFIX = /(?:^|[._-])(?:path|dir|cwd)$/i

// Forward-slash WSL roots (//wsl/, //wsl$/, //wsl.localhost/) that the backslash UNC rule cannot match.
// Quoted paths keep spaces; unquoted ones keep escaped spaces and still match after a label:// prefix.
export const QUOTED_FORWARD_SLASH_WSL_PATH_SOURCE =
  /(["'`])\/\/wsl(?:\$|\.localhost)?[\\/](?:(?!\1)[^<>\n\r])+\1/.source
export const UNQUOTED_FORWARD_SLASH_WSL_PATH_SOURCE =
  /(?<![A-Za-z0-9._/-])\/\/wsl(?:\$|\.localhost)?[\\/](?:\\ |[^\s"'`<>)])*/.source

// A path component with spaces must have every word start with a capital or caseless letter and
// end at a separator, so prose after an unquoted path stays readable. Do not add an `i` flag to
// these patterns: under /i, \p{Lu} also matches lowercase letters.
const PLAIN_PATH_CHARS_SOURCE = /[^\s"'`<>)/\\]*(?:\\ [^\s"'`<>)/\\]*)*/.source
// A backslash before a space escapes that space, so `~/My\ Notes` keeps its last word.
const PATH_SEPARATOR_SOURCE = /(?:\/|\\(?! ))/.source
const SPACED_PATH_WORD_SOURCE = /[\p{Lu}\p{Lo}][^\s\\/:,;!?"'`<>)=]*/u.source
const SPACED_PATH_SEGMENT_SOURCE = `(?:${SPACED_PATH_WORD_SOURCE}(?: ${SPACED_PATH_WORD_SOURCE}){1,3})`
const UNQUOTED_PATH_SEGMENT_SOURCE = `(?:${PLAIN_PATH_CHARS_SOURCE}|${SPACED_PATH_SEGMENT_SOURCE})`
const UNQUOTED_PATH_BODY_SOURCE = `(?:${UNQUOTED_PATH_SEGMENT_SOURCE}${PATH_SEPARATOR_SOURCE})*${PLAIN_PATH_CHARS_SOURCE}`
const UNQUOTED_PATH_AT_LEAST_ONE_SOURCE = `${/(?=(?:\\ |[^\s"'`<>)]))/.source}${UNQUOTED_PATH_BODY_SOURCE}`

// A profile name may start with any character; its extra words must still be capitalized or caseless.
const SPACED_PROFILE_FOLDER_SOURCE = `${/(?:(?<![A-Za-z0-9])[A-Za-z]:|(?<![A-Za-z0-9./])(?=\/))([\\/])[Uu]sers\1[^\s\\/:,;!?"'`<>)]+/.source}(?: ${SPACED_PATH_WORD_SOURCE}){1,3}\\1`
export const SPACED_PROFILE_PATH_SOURCE = `${SPACED_PROFILE_FOLDER_SOURCE}${/[^\s"'`<>)]*/.source}`

// Lowercase words that follow a bare profile folder in messages, such as `/Users/bob and src/main.ts`:
// the first list ends a name anywhere, the others only at a separator. A name that ends in one of these
// words stays readable, so leave out surnames and account words such as `read`, `dev` or `user`.
const PROSE_WORDS =
  'about|above|across|after|against|all|along|already|also|among|and|another|are|around|as|at|be|bearer|because|been|before|behind|being|belongs|below|between|beyond|both|but|by|cannot|changed|checkout|clone|cloned|commit|contains|could|did|diff|differs|does|down|during|each|every|exceeds|except|exists|exited|expected|failed|fetch|for|from|had|has|have|if|in|inside|into|is|it|its|keeps|kept|like|loads|merge|missing|must|near|needs|not|of|off|on|only|onto|opening|or|our|outside|over|past|plus|points|pull|push|rebase|redirects|requires|returned|running|seems|should|since|skipped|skipping|than|that|the|their|then|these|this|those|though|through|to|try|type|under|unless|until|up|uses|using|versus|via|vs|was|were|when|where|whether|which|while|with|within|without|would|yet|your'
const PROSE_FOLDERS =
  'application|apps|build|config|dist|docs|feat|feature|file|files|fix|git|image|lib|logs|native|node|origin|out|packages|references|refs|routes|runtime|scripts|session|src|start|stdin|tests|text|upstream'
const PROSE_PAIRS = String.raw`a[\\/]b|i[\\/]o|n[\\/]a|read[\\/]write|w[\\/]o`
const LOWERCASE_NAME_WORD_SOURCE = String.raw`(?!(?:${PROSE_WORDS}|${PROSE_PAIRS})(?![\p{L}\p{N}])|(?:${PROSE_FOLDERS})[-\\/])\p{Ll}[\p{L}\p{M}\p{N}-]*`
// Listed by name, because `E` and capitals also fits names such as EMMA.
const ERROR_CODE_SOURCE =
  '(?:E(?:ACCES|BADF|BUSY|CONNREFUSED|CONNRESET|EXIST|INVAL|IO|ISDIR|LOOP|MFILE|NAMETOOLONG|NFILE|NOENT|NOMEM|NOSPC|NOTDIR|NOTEMPTY|NOTSUP|PERM|PIPE|ROFS|TIMEDOUT|XDEV)|ERR_[A-Z0-9_]{1,60})'
/** ` EACCES/EPERM` in a message. Codes that go on as a path, such as ` EPERM/app`, do not match. */
const ERROR_CODES_SOURCE = `(?: ${ERROR_CODE_SOURCE}){1,2}(?:\\1${ERROR_CODE_SOURCE})+${/(?=[.,;:!?"'`)\]]{0,3}(?:\s|$))/.source}`
const PROFILE_NAME_WORD_SOURCE = `(?: (?:${SPACED_PATH_WORD_SOURCE}|${LOWERCASE_NAME_WORD_SOURCE}))`
/** `/Users/john van smith` up to the separator or error codes after it, when an extra word is lowercase. Group 2 is the extra words.
 *  A folder with an equals sign or fullwidth colon may end in a secret's label, which later rules need. */
export const LOWERCASE_PROFILE_NAME_SOURCE = `${/(?:(?<![A-Za-z0-9])[A-Za-z]:|(?<![A-Za-z0-9./])(?=\/))(\\\\?|\/)[Uu]sers\1[^\s\\/:,;!?"'`<>)=\uff1a\uff1d]+/.source}(?=(?: ${SPACED_PATH_WORD_SOURCE}){0,2} \\p{Ll})(${PROFILE_NAME_WORD_SOURCE}{1,2}?(?=${ERROR_CODES_SOURCE})|${PROFILE_NAME_WORD_SOURCE}{1,3}(?=\\1))`

function unquotedPathPattern(source: string): RegExp {
  return new RegExp(`${source}${UNQUOTED_PATH_BODY_SOURCE}`, 'gu')
}

const LOWERCASE_PROFILE_PATH = unquotedPathPattern(LOWERCASE_PROFILE_NAME_SOURCE)

const SECRET_WORD = '(?:key|token|secret|pass-?\\w{0,40}|pwd|bearer|authorization)'
const LAST_WORD = /(?<![\w-])[\w-]+\\?[:=]?$/
const LABEL_WITHOUT_VALUE = new RegExp(
  String.raw`^(?:--[a-z][\w-]*[ \t]|(?:[\w-]*-)?bearer\s+[\w.~+/=-]|[\w-]*${SECRET_WORD}(?:\\?["'])?\s*[:=](?!\s*\[redacted[\w-]*\](?:[\s&,;]|$)))`,
  'i'
)
const LAST_FIELD = /(?<![^\s&,;])[^\s&,;]*$/
const LABEL_IN_FIELD = new RegExp(String.raw`${SECRET_WORD}[:=]|=\[redacted\]`, 'i')
const URL_USER_AT_END = /:\/\/[^\s\\/@]*$/
// The Korean passphrase and the ja and ko "API key" labels may hold a space, where a path ends.
const SPLIT_LABEL = /^(?:.?\uc554\ud638\s\ubb38\uad6c|api\s(?:\u30ad\u30fc|\ud0a4))=/i

/** Whether a path ends in a secret's label, or inside its value, and the rest of it in `rest` is still to
 *  be redacted by a later rule or a second pass. Taking the label with the path would leave that readable. */
export function endsInPendingLabel(path: string, rest: string): boolean {
  const next = rest.slice(0, 80)
  return (
    LABEL_WITHOUT_VALUE.test((LAST_WORD.exec(path)?.[0] ?? '') + next) ||
    SPLIT_LABEL.test(path.slice(-3) + next) ||
    (URL_USER_AT_END.test(path) && /^[^\s@]+@/.test(next)) ||
    (/^[^\s&,;]/.test(next) && LABEL_IN_FIELD.test(LAST_FIELD.exec(path)?.[0] ?? ''))
  )
}

// A path glued to a folder with spaces is the separator that keeps that folder whole.
const SPACED_FOLDER_BEFORE = new RegExp(`[\\\\/]${SPACED_PATH_SEGMENT_SOURCE}$`, 'u')

function leavesTextToLaterRules(path: string, at: number, text: string): boolean {
  return (
    endsInPendingLabel(path, text.slice(at + path.length)) ||
    SPACED_FOLDER_BEFORE.test(text.slice(Math.max(0, at - 600), at))
  )
}

const SERVER_PATH_PATTERNS = [
  /(["'`])file:\/\/(?:(?!\1)[^<>\n\r])+\1/gi,
  new RegExp(`[Ff][Ii][Ll][Ee]:\\/\\/${UNQUOTED_PATH_AT_LEAST_ONE_SOURCE}`, 'gu'),
  /(["'`])(?:\/[A-Za-z0-9._-]+\/|~[\\/])(?:(?!\1)[^<>\n\r])+\1/gi,
  new RegExp(QUOTED_FORWARD_SLASH_WSL_PATH_SOURCE, 'gi'),
  /(["'`])[A-Za-z]:[\\/](?:(?!\1)[^<>\n\r])+\1/gi,
  /(["'`])\\\\[^\\\s"'`<>\n\r)]+\\(?:(?!\1)[^<>\n\r])+\1/gi,
  unquotedPathPattern(
    /(?<![A-Za-z0-9._/-])\/\/[Ww][Ss][Ll](?:\$|\.[Ll][Oo][Cc][Aa][Ll][Hh][Oo][Ss][Tt])?[\\/]/.source
  ),
  new RegExp(`(?<![A-Za-z0-9._/-])~[\\\\/]${UNQUOTED_PATH_AT_LEAST_ONE_SOURCE}`, 'gu'),
  unquotedPathPattern(SPACED_PROFILE_FOLDER_SOURCE),
  LOWERCASE_PROFILE_PATH,
  // Windows first: `C:/...` would otherwise match the POSIX rule from its first slash.
  unquotedPathPattern(/(?<![A-Za-z0-9])[A-Za-z]:[\\/]/.source),
  unquotedPathPattern(/(?<![A-Za-z0-9./])\/[A-Za-z0-9._-]+\//.source),
  unquotedPathPattern(/\\\\[^\\\s"'`<>\n\r)]+\\/.source),
  /%(?:USERPROFILE|APPDATA|LOCALAPPDATA|HOMEDRIVE|HOMEPATH)%[^\s"'`<>)]*/gi
]

// A line that ends in `:line`, or a last line in V8's four-space indent that was cut off before it.
// ` {` is what Node prints after the last frame of an error with extra fields.
const STACK_FRAME_LINE =
  /^(?:[ \t]*at .*:\d+\)?(?=(?: \{|[ \t]*)$)| {4,}at .*(?=[\r\n]*(?![\s\S])))/gm
// `~/.name` stays for the later rules: it names no user, and crash reports keep it readable.
// Quoted paths match first and are left as they are, because the later rules need both quotes.
const STACK_FRAME_PATH =
  /(["'`])(?:[A-Z]:[\\/]|\\\\|\/|~[\\/]|file:\/\/)(?:(?!\1)[^<>\n\r])+\1|(?<=[ (])(?:[A-Z]:[\\/]|\\\\|\/|~[\\/](?!\.)|file:\/\/).*?(\)?)(?=$|(?<=:\d{1,9}\)?) +at )/gi

/** Redacts each stack frame from its path to the end of the frame. Unquoted paths elsewhere stop at
 *  whitespace to preserve prose, but a frame's end is known, so its folders may contain spaces. */
export function redactStackFramePaths(input: string, marker: string): string {
  return input.replace(STACK_FRAME_LINE, (frame) =>
    frame.replace(STACK_FRAME_PATH, (path, quote?: string, bracket = '') =>
      quote ? path : `${marker}${bracket}`
    )
  )
}

export function isServerPathKey(key: string): boolean {
  const normalized = key.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase()
  return SERVER_PATH_KEY_EXACT.has(normalized) || SERVER_PATH_KEY_SUFFIX.test(normalized)
}

/** Every path span in the original text, for a merge with remembered values that could hide a path's root. */
export function findServerPathSpans(input: string): RedactionSpan[] {
  return [
    ...findStackFramePathSpans(input),
    ...SERVER_PATH_PATTERNS.flatMap((pattern) => serverPathPatternSpans(input, pattern))
  ]
}

function keepsPathForLaterRules(pattern: RegExp, path: string, at: number, text: string): boolean {
  return pattern === LOWERCASE_PROFILE_PATH && leavesTextToLaterRules(path, at, text)
}

function serverPathPatternSpans(input: string, pattern: RegExp): RedactionSpan[] {
  return [...input.matchAll(pattern)]
    .filter((m) => !keepsPathForLaterRules(pattern, m[0], m.index, input))
    .map((m) => ({ start: m.index, end: m.index + m[0].length, mask: '[redacted:path]' }))
}

// The spans `redactStackFramePaths` masks: a frame's path may hold spaces the other rules stop at.
function findStackFramePathSpans(input: string): RedactionSpan[] {
  return [...input.matchAll(STACK_FRAME_LINE)].flatMap((frame) =>
    [...frame[0].matchAll(STACK_FRAME_PATH)]
      .filter((path) => !path[1])
      .map((path) => {
        const start = frame.index + path.index
        return {
          start,
          end: start + path[0].length - (path[2]?.length ?? 0),
          mask: '[redacted:path]'
        }
      })
  )
}

/** Redacts embedded local filesystem paths (POSIX, macOS, Windows, UNC, file://, ~/, ~\, %ENV%) idempotently. */
export function redactServerPaths(input: string): string {
  if (typeof input !== 'string' || input.length === 0) {
    return input
  }
  let out = redactStackFramePaths(input, '[redacted:path]')
  for (const pattern of SERVER_PATH_PATTERNS) {
    // With values remembered, a mask goes through the same check, so its edge can't rebuild one.
    out = hasKnownSecrets()
      ? replaceMergedSpans(out, serverPathPatternSpans(out, pattern))
      : out.replace(pattern, (path, ...args) =>
          keepsPathForLaterRules(pattern, path, Number(args.at(-2)), String(args.at(-1)))
            ? path
            : '[redacted:path]'
        )
  }
  return out
}
