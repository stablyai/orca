// What Slack text redaction treats as a local path or a whole link reference.

const SEGMENT = String.raw`[^\s\\/()<>\[\]{}\x60"'|*]+`
// A spaced word belongs to a Windows profile name only if capitalised or caseless and before a backslash; a `:` in it starts another path.
const WINDOWS_NAME_WORD = String.raw`[^\s\\/:()<>\[\]{}\x60"'|*]+`
const WINDOWS_OWNER = String.raw`${SEGMENT}(?:(?<![,;:!?]|[^\\/ ]{2}\.)(?: \p{Lu}${WINDOWS_NAME_WORD}(?<![,;!?])){0,2} (?=[\p{Lu}\p{Lo}])${WINDOWS_NAME_WORD}(?=\\(?!\\*[()<>\[\]{}\x60"'|*])))?`
// A root ends at a separator, the end, a non-word character, or a sentence's full stop.
const END = String.raw`(?=[\\/]|$|[^\p{L}\p{N}_.-]|\.(?![\p{L}\p{N}_-]))`
const FLAG_LOOKBEHIND = String.raw`(?<=(?:^|[\s"'\x60(\[{,;])-[A-Za-z][A-Za-z0-9_-]{0,15})`
const BARE_BOUNDARY = String.raw`(?:(?<![\w./:~$%-])|${FLAG_LOOKBEHIND})`
const FILE_SCHEME = String.raw`[fF][iI][lL][eE]:`
const LOCALHOST = String.raw`[Ll][Oo][Cc][Aa][Ll][Hh][Oo][Ss][Tt]`
const FILE_ROOT = String.raw`${FILE_SCHEME}(?:\/\/(?:${LOCALHOST})?)?(?:\/(?=[A-Za-z]:))?`
const URL_SCHEME = String.raw`[A-Za-z][A-Za-z0-9+.-]{0,31}:\/\/`
const USERS = String.raw`[Uu][Ss][Ee][Rr][Ss]`
const HOME_DIR = String.raw`[Hh][Oo][Mm][Ee]`
const ROOT_DIR = String.raw`[Rr][Oo][Oo][Tt]`
const DOCS_AND_SETTINGS = String.raw`[Dd][Oo][Cc][Uu][Mm][Ee][Nn][Tt][Ss] [Aa][Nn][Dd] [Ss][Ee][Tt][Tt][Ii][Nn][Gg][Ss]`
const WSL_DISTRO = String.raw`(?:\\\\|\/\/|${FILE_SCHEME}\/\/(?:\/\/)?)[wW][sS][lL](?:\$|\.[lL][oO][cC][aA][lL][hH][oO][sS][tT])[\\/]${SEGMENT}`
const UNC_HOST = String.raw`[A-Za-z0-9][A-Za-z0-9._$-]{0,255}`
const UNC_ROOT = String.raw`(?:\\\\${UNC_HOST}\\${SEGMENT}|${FILE_SCHEME}\/\/${UNC_HOST}\/${SEGMENT}(?=\/))`
// Forward-slash UNC applies only to bare text so protocol-relative URLs in links and images stay intact.
const UNC_SLASH_BARE = String.raw`\/\/${UNC_HOST}\/${SEGMENT}(?=\/)`
const PROTOCOL_RELATIVE = String.raw`\/\/(?![wW][sS][lL](?:\$|\.[lL][oO][cC][aA][lL][hH][oO][sS][tT])[\\/])(?=[A-Za-z0-9\[])`
const TILDE_USER = String.raw`(?:(?<![\p{L}\p{N}])|${FLAG_LOOKBEHIND})~[A-Za-z_][A-Za-z0-9._-]{0,63}(?=[\\/])`
const HOME = String.raw`(?:${TILDE_USER}|~|\$HOME|\/${ROOT_DIR}|\/(?:${USERS}|${HOME_DIR})\/${SEGMENT}|\/(?:mnt|cygdrive)\/[A-Za-z]\/${USERS}\/${SEGMENT}|\/[A-Za-z]\/${USERS}\/${SEGMENT}|[A-Za-z]:[\\/](?:${USERS}|${DOCS_AND_SETTINGS})[\\/]${WINDOWS_OWNER}|${WSL_DISTRO}[\\/](?:${HOME_DIR}[\\/]${SEGMENT}|${ROOT_DIR}))`
const LOCAL_ROOT = String.raw`(?:${FILE_ROOT})?(?:${HOME}|\/(?:${USERS}|${HOME_DIR}|tmp|private|opt|srv|[Vv]olumes|var\/(?:folders|tmp|www|log|lib|run))|\/(?:mnt|cygdrive)\/[A-Za-z](?=\/)|\/[A-Za-z]\/${USERS}|[A-Za-z]:(?=\\|\/(?!\/)))|${UNC_ROOT}`
// Windows folder names often hold spaces: a spaced word still belongs to the path when a separator follows it.
const WSL_PART = String.raw`[^\s,<>\[\]{}\x60"'|*]{1,4096}`
const WSL_PATH = String.raw`${WSL_DISTRO}${END}(?:[\\/]${WSL_PART}(?: {1,64}(?!${URL_SCHEME})${WSL_PART}(?=[\\/]))*)*[\\/]?`
const PATH_CHAR = String.raw`[^\s()<>\[\]{}\x60"'|*]`
const HOME_PARENT = String.raw`[\\/](?:${USERS}|${HOME_DIR}|User Profiles|Home Folders)[\\/]`
// A capitalised word before a separator can continue a folder name, never after a file extension or line number.
const FOLDER_SPACE = String.raw`(?<=[\p{L}\p{N}_-])(?<!\.[\p{L}\p{N}_-]{1,32}|[:#][LC\d:-]{1,32}) (?=\p{Lu}\p{Ll}[^\s\\/:()<>\[\]{}\x60"'|*]*[\\/])`
const SPACED_PATH_CHAR = String.raw`(?:${PATH_CHAR}|${FOLDER_SPACE})`
// Unquoted, that word may be another argument, so join only standard folder names and paths that hold a home folder.
const STANDARD_FOLDER = String.raw`(?<=[\\/](?:My |User (?=Profiles[\\/])|Home (?=Folders[\\/])|Application (?=Support[\\/])|(?:Program|Common) (?=Files[\\/])|Group (?=Containers[\\/])|Mobile (?=Documents[\\/])|Start (?=Menu[\\/])|Local (?=Settings[\\/])|Saved (?=Games[\\/])))`
const NESTED_HOME = String.raw`(?:(?<=${HOME_PARENT}${SEGMENT} )|(?=${SPACED_PATH_CHAR}{0,256}${HOME_PARENT}${SEGMENT}(?:[\\/]|${FOLDER_SPACE})))`
const PATH_CHARS = String.raw`(?:${PATH_CHAR}(?:${PATH_CHAR}|${FOLDER_SPACE}(?:${STANDARD_FOLDER}|${NESTED_HOME})){0,4095})?`
const QUOTED_PATH = String.raw`(?<=["'])(?:${LOCAL_ROOT}|${UNC_SLASH_BARE})${END}${PATH_CHAR}${SPACED_PATH_CHAR}{0,4095}(?<![\\/])(?=["'])`
// CommonMark-style: one level of balanced brackets in a label (with backslash escapes), parentheses in a destination.
const LABEL_ATOM = String.raw`(?:\\[^\n]|[^\\[\]\n])`
const LABEL = String.raw`(?:${LABEL_ATOM}|\[${LABEL_ATOM}{0,1000}\]){0,1000}`
const DESTINATION = String.raw`(?:[^()\n]|\([^()\n]{0,4096}\)){0,4096}`
// Paths with "..", "~", a second path after ":" or a spaced folder name stay local, and so do ones too long to check.
const NOT_LOCAL = String.raw`(?![^\s\x60"']{257}|[^\s\x60"']{0,256}(?:\.\.|(?<!~)~(?!~)|~[\\/\p{L}\p{N}_]|:(?!\/\/)[\\/]|${FOLDER_SPACE}))`
// Not a route: a path to a file name, or one side of a folder mapping like "/users:ro".
const NOT_FILE = String.raw`(?!:\S|[^\s?#()<>\[\]{}\x60"'|*]{0,256}\.[\p{L}\p{N}])`
// Lowercase /users is also an API route: alone or before a placeholder, and before any name after an HTTP verb.
const USERS_ROUTE = String.raw`\/users(?:\/(?=[:<\[]|\$?\{(?!USER\b)|$|[\s?#,;!)\x60"'|*])|(?![^\s?#()<>\[\]{}\x60"'|*]*[\\/])${END}${NOT_FILE})${NOT_LOCAL}`
const VERB_ROUTE = String.raw`(?<=\b(?:GET|POST|PUT|PATCH|DELETE|OPTIONS)[ \t\x60*|]{1,6})\/users${END}${NOT_FILE}${NOT_LOCAL}`
// Whole references first; remote URL targets are skipped before looking for another reference.
export const REFERENCE = new RegExp(
  [
    String.raw`(?<markdown>!?\[(?<markdownLabel>${LABEL})\]\(\s{0,4096}(?<markdownScheme>(?:(?!${FILE_SCHEME})${URL_SCHEME}|${PROTOCOL_RELATIVE})))`,
    String.raw`!\[(?<alt>${LABEL})\]\((?<image>${DESTINATION})(?<!\\)\)`,
    String.raw`\[(?<label>${LABEL})\]\((?<link>${DESTINATION})(?<!\\)\)`,
    String.raw`<(?<slack>[^<>|\n]{1,4096})(?:\|(?<slackLabel>[^<>\n]{0,1000}))?>`,
    String.raw`(?<remote>(?<![\w.+-])(?!${FILE_SCHEME})${URL_SCHEME})`,
    String.raw`(?<bare>${BARE_BOUNDARY}(?!${USERS_ROUTE}|${VERB_ROUTE})(?:${WSL_PATH}|${QUOTED_PATH}|(?:${LOCAL_ROOT}|${UNC_SLASH_BARE})${END}${PATH_CHARS}))`
  ].join('|'),
  'gu'
)
export const STARTS_LOCAL = new RegExp(String.raw`^(?:${LOCAL_ROOT}|${WSL_DISTRO})${END}`, 'u')
export const HOME_PREFIX = new RegExp(String.raw`^(?:${FILE_ROOT})?${HOME}(?=[\\/]|$)`, 'u')
