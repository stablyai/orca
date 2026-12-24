import { terminalFileLinkRangesOverlap } from './terminal-file-link-detection-ranges'

const TARGET_CHAR = String.raw`[^\s"'\x60<>|,;]`
// Why: Yarn and pnpm print local packages as `pkg@workspace:packages/pkg`; a one-letter host is a Windows drive, and `:40:` a grep line number.
const HOST = String.raw`@(?!(?:workspace|file|link|portal|patch):)(?:\[[^\s[\]]+\]|[\p{L}\p{N}][\p{L}\p{N}._-]+):(?!\d+:|\s)`
// Why: `user@host:~/proj$ ` and `user@host:~/proj (main)$ ` are prompts whose folder is on the terminal's own host.
const SHELL_PROMPT_END = String.raw`(?:(?<=[$#%])|(?: \([^()]*\))?(?: ?[$%❯➜]|[#>]))(?!\S)`
const URL_TOKEN = String.raw`:\/\/[^\s"'\x60<>()[\]{}|]*`
const QUOTED_TARGET = String.raw`(["'])[^\s"'\x60/\\@]+${HOST}[^"'\r\n]*\1`
// Why: like scp, a slash before the colon means a local path.
const UNQUOTED_TARGET = String.raw`(?<=(?:^|[\s"'\x60()[\]{}<>|,;])[^\s"'\x60()[\]{}<>|,;/\\@]+)${HOST}${TARGET_CHAR}*(?:${SHELL_PROMPT_END}(?<shellPrompt>)|)`

// Why: a rooted folder at the line start is a prompt whatever follows it (`user@host:~/proj main $`, or a two-line prompt); a time, symbol or `(venv)` may come first, also glued to a `[` (`┌─[user@host:~/proj]`).
const LINE_START_PROMPT_REGEX = new RegExp(
  String.raw`^\s*(?:(?:\([^()]*\)|[^\s\p{L}(]+)\s+)*(?:(?:\([^()]*\)|[^\s\p{L}(])*\[)?[^\s"'\x60/\\@[]+${HOST}[~/]`,
  'u'
)

const REMOTE_TARGET_REGEX = new RegExp(`${URL_TOKEN}|${QUOTED_TARGET}|${UNQUOTED_TARGET}`, 'gu')

/** Whether an index is past the `@` of an scp target (`user@host:path`) or a URL with userinfo: a path on another machine. */
export function createRemoteTargetClassifier(lineText: string): (index: number) => boolean {
  const ranges: [number, number][] = []
  if (!lineText.includes('@')) {
    return () => false
  }
  const promptPrefixEnd = LINE_START_PROMPT_REGEX.exec(lineText)?.[0].length ?? 0
  for (const match of lineText.matchAll(REMOTE_TARGET_REGEX)) {
    const start = match.index ?? 0
    const markOffset = match[0].indexOf('@')
    const isShellPrompt =
      match.groups?.shellPrompt !== undefined || start + markOffset < promptPrefixEnd
    if (markOffset !== -1 && !isShellPrompt) {
      ranges.push([start + markOffset, start + match[0].length])
    }
  }
  return (index) =>
    terminalFileLinkRangesOverlap({ text: '', startIndex: index, endIndex: index + 1 }, ranges)
}
