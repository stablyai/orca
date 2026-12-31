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

function unquotedPathPattern(source: string): RegExp {
  return new RegExp(`${source}${UNQUOTED_PATH_BODY_SOURCE}`, 'gu')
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
    ...SERVER_PATH_PATTERNS.flatMap((pattern) =>
      [...input.matchAll(pattern)].map((m) => ({
        start: m.index,
        end: m.index + m[0].length,
        mask: '[redacted:path]'
      }))
    )
  ]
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
      ? replaceMergedSpans(
          out,
          [...out.matchAll(pattern)].map((m) => ({
            start: m.index,
            end: m.index + m[0].length,
            mask: '[redacted:path]'
          }))
        )
      : out.replace(pattern, '[redacted:path]')
  }
  return out
}
