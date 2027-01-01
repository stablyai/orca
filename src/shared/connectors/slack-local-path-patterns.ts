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
// Whole references first; remote URL targets are skipped before looking for another reference.
export const REFERENCE = new RegExp(
  [
    String.raw`(?<markdown>!?\[(?<markdownLabel>${LABEL})\]\(\s{0,4096}(?<markdownScheme>(?:(?!${FILE_SCHEME})${URL_SCHEME}|${PROTOCOL_RELATIVE})))`,
    String.raw`!\[(?<alt>${LABEL})\]\((?<image>${DESTINATION})(?<!\\)\)`,
    String.raw`\[(?<label>${LABEL})\]\((?<link>${DESTINATION})(?<!\\)\)`,
    String.raw`<(?<slack>[^<>|\n]{1,4096})(?:\|(?<slackLabel>[^<>\n]{0,1000}))?>`,
    String.raw`(?<remote>(?<![\w.+-])(?!${FILE_SCHEME})${URL_SCHEME})`,
    String.raw`(?<bare>${BARE_BOUNDARY}(?:${WSL_PATH}|${QUOTED_PATH}|(?:${LOCAL_ROOT}|${UNC_SLASH_BARE})${END}${PATH_CHARS}))`
  ].join('|'),
  'gu'
)
export const STARTS_LOCAL = new RegExp(String.raw`^(?:${LOCAL_ROOT}|${WSL_DISTRO})${END}`, 'u')
export const HOME_PREFIX = new RegExp(String.raw`^(?:${FILE_ROOT})?${HOME}(?=[\\/]|$)`, 'u')

// Chinese and Japanese put no space after a path, so their punctuation can end one. Quotes that other languages share count only before such text.
const CJK_WORD = String.raw`[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\u30fc]`
const CLAUSE_MARK = String.raw`[\u3001\u3002\uff01\uff08\uff09\uff0c\uff1a\uff1b\uff1f\u3010\u3011]`
const CJK_MARK = String.raw`(?:${CLAUSE_MARK}|[\u3008-\u300f\u2018\u2019\u201c\u201d](?=${CLAUSE_MARK}|${CJK_WORD}))`
const EXTENSION = String.raw`\.\d?[A-Za-z][A-Za-z0-9]{0,15}(?:[:#][LC\d:-]{1,32})?`
const AFTER_EXTENSION = String.raw`(?<=${EXTENSION})(?:${CJK_MARK}|[\u2014\u2026]{0,2}${CJK_WORD})`
// Brackets around part of a folder name are not prose.
const BRACKETED = String.raw`[\uff08\u3010\u3008\u300a\u300c\u300e\u2018\u201c][^\\/\uff08\uff09\u3008-\u3011\u2018\u2019\u201c\u201d]{0,256}[\uff09\u3011\u3009\u300b\u300d\u300f\u2019\u201d]`
const NEXT_TARGET = String.raw`(?:${LOCAL_ROOT}${END}|https?:\/\/)`
const ACCOUNT_PARENT = String.raw`(?:${USERS}|(?<!\$)${HOME_DIR}|User Profiles|Home Folders|${DOCS_AND_SETTINGS})`
const IN_ACCOUNT_NAME = String.raw`(?<=(?:(?:${ACCOUNT_PARENT}|[\\/]\.\.?)[\\/]+[^\\/]{0,255}|~[A-Za-z_][A-Za-z0-9._-]{0,63}[\\/])[\\/.,;:!?]*)`
const OWN_HOME = String.raw`^(?:${FILE_ROOT})?${HOME}`
// An account name may hold these marks itself, so it ends only at a separator, the end or another target.
const pathBefore = (prose: string): RegExp => {
  const stop = String.raw`(?:(?=${prose})(?:(?!${IN_ACCOUNT_NAME})|(?<=${OWN_HOME}[\\/]+))|(?=${CJK_MARK}(?:$|${NEXT_TARGET}))(?<=${OWN_HOME}))`
  return new RegExp(
    String.raw`^(?:[\0-\x7f]|(?!${stop})(?:${BRACKETED}|(?!${BRACKETED})[^\0-\x7f]))+(?=${stop})`,
    'u'
  )
}
export const CJK_TEXT = new RegExp(String.raw`${CJK_WORD}|${CLAUSE_MARK}`, 'u')
/** The path at the start of a match that runs on into Chinese or Japanese prose. */
export const PATH_BEFORE_PROSE = pathBefore(`(?:${AFTER_EXTENSION}|(?!${BRACKETED})${CJK_MARK})`)
// Quotes or a code span usually hold one path, so text inside them needs more proof: another target, or a mark after an extension unless a file name comes last.
const NEXT_HOME = String.raw`[^\\/]{0,64}(?:\/(?:${USERS}|${HOME_DIR})\/|(?<![A-Za-z])[A-Za-z]:[\\/]|https?:\/\/)`
const BEFORE_TARGET = String.raw`${CJK_MARK}${NEXT_TARGET}|${AFTER_EXTENSION}${NEXT_HOME}`
/** The same for a match that fills quotes or a code span. */
export const DELIMITED_PATH_BEFORE_PROSE = pathBefore(
  `(?:${BEFORE_TARGET}|(?<=${EXTENSION})${CJK_MARK})`
)
export const DELIMITED_PATH_BEFORE_TARGET = pathBefore(`(?:${BEFORE_TARGET})`)
export const ENDS_IN_FILE = new RegExp(String.raw`${EXTENSION}[.,;:!?]*$`, 'u')
/** What must not be left once a match is split: an account name, or a path still written out. */
export const STILL_PRIVATE = new RegExp(
  String.raw`${ACCOUNT_PARENT}[\\/]|~[A-Za-z_]|${BARE_BOUNDARY}(?:${LOCAL_ROOT})(?=[\\/])`,
  'u'
)
/** An account name before a space, comma or parenthesis, with the next word: it may belong to the name. */
export const SPACED_ACCOUNT = new RegExp(
  String.raw`(?:${ACCOUNT_PARENT}|[\\/]\.\.?)[\\/]+(?=([^\s\\/()]+(?:[\\/][\\/.,;:!?]*)?[ (),][^\s\\/()]*))`,
  'gu'
)
