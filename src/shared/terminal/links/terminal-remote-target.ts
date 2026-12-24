const TARGET_CHAR = String.raw`[^\s"'\x60<>|,;\\]`
const TARGET_ESCAPE = String.raw`(?:\\["'\\]|\\(?![\\"']))`
// Why: Yarn and pnpm print local packages as `pkg@workspace:packages/pkg`; a one-letter host is a Windows drive, and `:40:` a grep line number.
const HOST = String.raw`@(?!(?:workspace|file|link|portal|patch):)(?:\[[^\s[\]]+\]|[\p{L}\p{N}][\p{L}\p{N}._-]+):(?!\d+:|\s)`
// Why: `user@host:~/proj$ ` and `user@host:~/proj (main)$ ` are prompts whose folder is on the terminal's own host.
const SHELL_PROMPT_END = String.raw`(?:(?<=[$#%])|(?: \([^()]*\))?(?: ?[$%❯➜]|[#>]))(?!\S)`
const URL_TOKEN = String.raw`:\/\/(?:[^\s"'\x60<>()[\]{}|\\]|\\(?![\\"'])|\\\\)*`
const ESCAPED_QUOTE = String.raw`\\["'\\]`
const DOUBLE_QUOTED_BODY = String.raw`(?:\\[^\r\n]|[^"\\\r\n])*`
const ESCAPED_DOUBLE_QUOTED_BODY = String.raw`(?:\\[^"\r\n]|[^"\\\r\n])*`
const SINGLE_QUOTED_TARGET = String.raw`'[^\s"'\x60/\\@]+${HOST}[^'\r\n]*'`
const DOUBLE_QUOTED_TARGET = String.raw`"[^\s"'\x60/\\@]+${HOST}${DOUBLE_QUOTED_BODY}"`
const ESCAPED_DOUBLE_QUOTED_TARGET = String.raw`\\"[^\s"'\x60/\\@]+${HOST}${ESCAPED_DOUBLE_QUOTED_BODY}\\"`
// Why: scan multi-word quoted strings separately so a closing quote cannot open an inline quote on a remote target inside it.
const SINGLE_QUOTED_SPAN = String.raw`(?<![\p{L}\p{N}_])'(?<sqInner>[^'\r\n]*)'`
const DOUBLE_QUOTED_SPAN = String.raw`"(?<dqInner>${DOUBLE_QUOTED_BODY})(?<dqClose>"|\\?(?=[\r\n]|$))`

// Why: a rooted folder at the line start is a prompt whatever follows it (`user@host:~/proj main $`, or a two-line prompt); a time, symbol or `(venv)` may come first, also glued to a `[` (`┌─[user@host:~/proj]`).
const LINE_START_PROMPT_REGEX = new RegExp(
  String.raw`^\s*(?:(?:\([^()]*\)|[^\s\p{L}(]+)\s+)*(?:(?:\([^()]*\)|[^\s\p{L}(])*\[)?[^\s"'\x60/\\@[]+${HOST}[~/]`,
  'u'
)

function createRemoteTargetRegex(allowDoubleQuote: boolean): RegExp {
  const quotedTarget = allowDoubleQuote
    ? `(?:${DOUBLE_QUOTED_TARGET}|${SINGLE_QUOTED_TARGET})`
    : `(?:${ESCAPED_DOUBLE_QUOTED_TARGET}|${SINGLE_QUOTED_TARGET})`
  const quotedSpan = allowDoubleQuote
    ? `(?:${DOUBLE_QUOTED_SPAN}|${SINGLE_QUOTED_SPAN})`
    : SINGLE_QUOTED_SPAN
  const inlineQuote = allowDoubleQuote
    ? `"${DOUBLE_QUOTED_BODY}"|'[^'\r\n]*'`
    : String.raw`'[^'\r\n]*'`
  // Why: like scp, a slash before the colon means a local path; inline quoted segments (`user@host:"/tmp/a"`) stay part of the remote target.
  const unquotedTarget = String.raw`(?<=(?:^|[\s"'\x60()[\]{}<>|,;])[^\s"'\x60()[\]{}<>|,;/\\@]+)${HOST}(?:${TARGET_CHAR}|${TARGET_ESCAPE}|${inlineQuote})*(?:${SHELL_PROMPT_END}(?<shellPrompt>)|)`
  return new RegExp(
    `${URL_TOKEN}|${quotedTarget}|${ESCAPED_QUOTE}|${quotedSpan}|${unquotedTarget}`,
    'gu'
  )
}

const REMOTE_TARGET_REGEX = createRemoteTargetRegex(true)
// Why: every `"` inside `dqInner` is escaped, so omit double-quote delimiters when scanning inside it.
const DOUBLE_QUOTED_INNER_REGEX = createRemoteTargetRegex(false)

function collectRemoteTargetRanges(
  text: string,
  offset: number,
  promptPrefixEnd: number,
  ranges: [number, number][],
  regex: RegExp = REMOTE_TARGET_REGEX
): void {
  for (const match of text.matchAll(regex)) {
    const start = offset + (match.index ?? 0)
    if (match.groups?.dqInner !== undefined) {
      if (match.groups.dqInner.includes('@')) {
        // Why: keep a non-whitespace boundary for a closed quote so trailing `#`/`$` does not match `SHELL_PROMPT_END`.
        const inner =
          match.groups.dqClose === '"' ? `${match.groups.dqInner}|` : match.groups.dqInner
        collectRemoteTargetRanges(
          inner,
          start + 1,
          promptPrefixEnd,
          ranges,
          DOUBLE_QUOTED_INNER_REGEX
        )
      }
      continue
    }
    if (match.groups?.sqInner !== undefined) {
      if (match.groups.sqInner.includes('@')) {
        collectRemoteTargetRanges(
          `${match.groups.sqInner}|`,
          start + 1,
          promptPrefixEnd,
          ranges,
          regex
        )
      }
      continue
    }
    const markOffset = match[0].indexOf('@')
    const isShellPrompt =
      match.groups?.shellPrompt !== undefined || start + markOffset < promptPrefixEnd
    if (markOffset !== -1 && !isShellPrompt) {
      ranges.push([start + markOffset, start + match[0].length])
    }
  }
}

/** Ranges past the `@` of scp targets (`user@host:path`) and userinfo URLs: paths on another machine. */
export function findRemoteTargetRanges(lineText: string): [number, number][] {
  if (!lineText.includes('@')) {
    return []
  }
  const ranges: [number, number][] = []
  const promptPrefixEnd = LINE_START_PROMPT_REGEX.exec(lineText)?.[0].length ?? 0
  collectRemoteTargetRanges(lineText, 0, promptPrefixEnd, ranges)
  return ranges
}
