// What Slack text redaction treats as a local path or a whole link reference.

const SEGMENT = String.raw`[^\s\\/()<>\[\]{}\x60"'|*]+`
// A root ends at a separator, the end, a non-word character, or a sentence's full stop.
const END = String.raw`(?=[\\/]|$|[^\p{L}\p{N}_.-]|\.(?![\p{L}\p{N}_-]))`
const FILE_SCHEME = String.raw`[fF][iI][lL][eE]:`
const FILE_ROOT = String.raw`${FILE_SCHEME}\/\/(?:\/(?=[A-Za-z]:))?`
const URL_SCHEME = String.raw`[A-Za-z][A-Za-z0-9+.-]{0,31}:\/\/`
const WSL_DISTRO = String.raw`(?:\\\\|\/\/|${FILE_SCHEME}\/\/(?:\/\/)?)[wW][sS][lL](?:\$|\.[lL][oO][cC][aA][lL][hH][oO][sS][tT])[\\/]${SEGMENT}`
const HOME = String.raw`(?:~|\$HOME|\/root|\/(?:Users|home)\/${SEGMENT}|\/mnt\/[A-Za-z]\/Users\/${SEGMENT}|[A-Za-z]:[\\/]Users[\\/]${SEGMENT}|${WSL_DISTRO}[\\/](?:home[\\/]${SEGMENT}|root))`
const LOCAL_ROOT = String.raw`(?:${FILE_ROOT})?(?:${HOME}|\/(?:Users|home|tmp|private|var\/folders|var\/tmp)|\/mnt\/[A-Za-z]\/Users|[A-Za-z]:[\\/]Users)`
// Windows folder names often hold spaces: a spaced word still belongs to the path when a separator follows it.
const WSL_PART = String.raw`[^\s,<>\[\]{}\x60"'|*]{1,4096}`
const WSL_PATH = String.raw`${WSL_DISTRO}${END}(?:[\\/]${WSL_PART}(?: {1,64}(?!${URL_SCHEME})${WSL_PART}(?=[\\/]))*)*[\\/]?`
const PATH_CHARS = String.raw`[^\s()<>\[\]{}\x60"'|*]{0,4096}`
// CommonMark-style: one level of balanced brackets in a label, parentheses in a destination.
const LABEL = String.raw`(?:[^[\]\n]|\[[^[\]\n]{0,1000}\]){0,1000}`
const DESTINATION = String.raw`(?:[^()\n]|\([^()\n]{0,4096}\)){0,4096}`
// Whole references first; remote URL targets are skipped before looking for another reference.
export const REFERENCE = new RegExp(
  [
    String.raw`(?<markdown>!?\[(?<markdownLabel>${LABEL})\]\(\s{0,4096}(?<markdownScheme>(?!${FILE_SCHEME})${URL_SCHEME}))`,
    String.raw`!\[(?<alt>${LABEL})\]\((?<image>${DESTINATION})(?<!\\)\)`,
    String.raw`\[(?<label>${LABEL})\]\((?<link>${DESTINATION})(?<!\\)\)`,
    String.raw`<(?<slack>[^<>|\n]{1,4096})(?:\|(?<slackLabel>[^<>\n]{0,1000}))?>`,
    String.raw`(?<remote>(?<![\w.+-])(?!${FILE_SCHEME})${URL_SCHEME})`,
    String.raw`(?<bare>(?<![\w./:~$%-])(?:${WSL_PATH}|${LOCAL_ROOT}${END}${PATH_CHARS}))`
  ].join('|'),
  'gu'
)
export const STARTS_LOCAL = new RegExp(String.raw`^(?:${LOCAL_ROOT}|${WSL_DISTRO})${END}`, 'u')
export const HOME_PREFIX = new RegExp(String.raw`^(?:${FILE_ROOT})?${HOME}(?=[\\/]|$)`)
