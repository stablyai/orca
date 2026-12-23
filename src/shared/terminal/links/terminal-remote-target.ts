import { terminalFileLinkRangesOverlap } from './terminal-file-link-detection-ranges'

const TARGET_CHAR = String.raw`[^\s"'\x60<>|,;]`
// Why: Yarn and pnpm print local packages as `pkg@workspace:packages/pkg`; a one-letter host is a Windows drive, and `:40:` a grep line number.
const HOST = String.raw`@(?!(?:workspace|file|link|portal|patch):)(?:\[[^\s[\]]+\]|[\p{L}\p{N}][\p{L}\p{N}._-]+):(?!\d+:)`
// Why: `user@host:~/proj$ ` and `user@host:~/proj (main)$ ` are prompts whose folder is on the terminal's own host.
const SHELL_PROMPT_END = String.raw`(?:(?<=[$#%])|(?: \([^()]*\))?(?: ?[$%❯➜]|[#>]))(?!\S)`
const URL_TOKEN = String.raw`:\/\/[^\s"'\x60<>()[\]{}|]*`
const QUOTED_TARGET = String.raw`(["'])[^\s"'\x60/\\@]+${HOST}[^"'\r\n]*\1`
// Why: like scp, a slash before the colon means a local path.
const UNQUOTED_TARGET = String.raw`(?<=(?:^|[\s"'\x60()[\]{}<>|,;])[^\s"'\x60()[\]{}<>|,;/\\@]+)${HOST}${TARGET_CHAR}*(?:${SHELL_PROMPT_END}(?<shellPrompt>)|)`

// Why: a two-line prompt prints `user@host:~/proj` alone on its first line.
const PROMPT_ONLY_LINE_REGEX = new RegExp(
  String.raw`^\s*\[?[^\s"'\x60/\\@[]+${HOST}[~/][^\s\]]*\]?\s*$`,
  'u'
)

const REMOTE_TARGET_REGEX = new RegExp(`${URL_TOKEN}|${QUOTED_TARGET}|${UNQUOTED_TARGET}`, 'gu')

/** Whether an index is past the `@` of an scp target (`user@host:path`) or a URL with userinfo: a path on another machine. */
export function createRemoteTargetClassifier(lineText: string): (index: number) => boolean {
  const ranges: [number, number][] = []
  if (!lineText.includes('@') || PROMPT_ONLY_LINE_REGEX.test(lineText)) {
    return () => false
  }
  for (const match of lineText.matchAll(REMOTE_TARGET_REGEX)) {
    const markOffset = match[0].indexOf('@')
    const isShellPrompt = match.groups?.shellPrompt !== undefined
    if (markOffset !== -1 && !isShellPrompt) {
      const start = match.index ?? 0
      ranges.push([start + markOffset, start + match[0].length])
    }
  }
  return (index) =>
    terminalFileLinkRangesOverlap({ text: '', startIndex: index, endIndex: index + 1 }, ranges)
}
