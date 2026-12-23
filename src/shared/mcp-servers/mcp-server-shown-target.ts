// What a server runs or reaches, as text that may land in a log: no saved value, no name and
// password in an address nor what follows its `?`, and `•••` for an argument that looks like a key.
import type { BotToolServer } from '../bot-tools'
import { isSafeDisplayText } from '../text/display-text-safety'

export const MCP_HIDDEN_PART = '•••'

const SECRET_NAME =
  /key|token|secret|pass|pwd|credential|auth(?!ors?\b)|bearer|cookie|(?<![a-z])pat(?![a-z])/i
const HEADER_FLAG = /^(?:-H|--headers?)$/
const NAMED_VALUE = /^(-{0,2}[\w.-]+)(=|:\s*)(?=.)/
const SECRET_ASSIGNMENT =
  /([\w-]*(?:key|token|secret|pass|pwd|credential)[\w-]*=)("[^"]*"|'[^']*'|[^\s;&|]+)/gi
const KNOWN_TOKEN = /\b(?:sk-|gh[opsu]_|github_pat_|glpat-|xox[a-z]-|AKIA)[\w-]{8,}/g

/** An address that is all of its argument, or all after `--name=`: a quote or a space may stand in it. */
const WHOLE_ADDRESS = /^((?:-{0,2}[\w.-]+=)?(?:[a-z][a-z0-9+.-]*:)+\/\/)(.*)$/is
/** One in other text ends at the quote it opens with, or else at a space. */
const ADDRESS_IN_TEXT =
  /(["'])((?:[\w.-]+=)?[a-z][\w+.:-]*:\/\/)((?:(?!\1).)*)|([\w+.-]*:\/\/)(\S*)/gis

/** Without its name and password and what follows its `?`. A password may hold `/`, `?`, `#`, `\` or
 *  `@`: where it can't be told from the host, neither is shown. */
function hideInAddress(start: string, rest: string): string {
  const [, authority, path, tail] = /^([^/?#]*)([^?#]*)(.*)$/s.exec(rest)!
  const at = authority!.lastIndexOf('@')
  const mayHoldPassword = authority!.includes(':') && !/\bfile:\/\/$/i.test(start)
  if (
    (mayHoldPassword && `${path}${tail}`.includes('@')) ||
    (at !== -1 && authority!.includes('\\'))
  ) {
    return start + MCP_HIDDEN_PART
  }
  return [
    start,
    at === -1 ? '' : `${MCP_HIDDEN_PART}@`,
    authority!.slice(at + 1),
    hideInAddresses(path!),
    tail ? `?${MCP_HIDDEN_PART}` : ''
  ].join('')
}

const hideInAddresses = (text: string): string =>
  text.replace(ADDRESS_IN_TEXT, (_, quote, quotedStart, quotedRest, start, rest) =>
    quote ? quote + hideInAddress(quotedStart, quotedRest) : hideInAddress(start, rest)
  )

const hideKeys = (text: string): string =>
  text.replace(SECRET_ASSIGNMENT, `$1${MCP_HIDDEN_PART}`).replace(KNOWN_TOKEN, MCP_HIDDEN_PART)

function hideInText(text: string): string {
  const [, start, rest] = WHOLE_ADDRESS.exec(text) ?? []
  return hideKeys(start === undefined ? hideInAddresses(text) : hideInAddress(start, rest!))
}

/** As it is read when it is contacted, so the host shown is the host reached. */
function shownUrl(url: string): string {
  const { origin, pathname, search, hash } = new URL(url)
  return `${origin}${hideKeys(hideInAddresses(pathname))}${search || hash ? `?${MCP_HIDDEN_PART}` : ''}`
}

function hideInArgument(arg: string, previous: string): string {
  const named = NAMED_VALUE.exec(arg)
  if (
    named &&
    (SECRET_NAME.test(named[1]!) ||
      HEADER_FLAG.test(named[1]!) ||
      HEADER_FLAG.test(previous) ||
      /^-H[^=]*:/.test(named[0]))
  ) {
    return `${named[1]}${named[2]}${MCP_HIDDEN_PART}`
  }
  const isKeyValue =
    previous.startsWith('-') && !previous.includes('=') && SECRET_NAME.test(previous)
  return isKeyValue ? MCP_HIDDEN_PART : hideInText(arg)
}

/** Control and invisible characters spelled out, so what is shown can't differ from what is there. */
export const visibleText = (text: string): string =>
  isSafeDisplayText(text)
    ? text
    : [...text]
        .map((char) =>
          isSafeDisplayText(char) ? char : `\\u{${char.codePointAt(0)!.toString(16)}}`
        )
        .join('')

/** Quoted unless plain, so an argument can't pass for two or for a line of its own. */
const quoted = (word: string): string =>
  visibleText(/^[\w@%+=:,./?•-]+$/.test(word) ? word : JSON.stringify(word))

export function shownMcpServerTarget(server: BotToolServer): string {
  if ('url' in server) {
    return visibleText(shownUrl(server.url))
  }
  return [
    hideInText(server.command),
    ...server.args.map((arg, i) => hideInArgument(arg, server.args[i - 1] ?? ''))
  ]
    .map(quoted)
    .join(' ')
}

/** The names of a server's headers or environment values, never the values. */
export function mcpServerKeyNames(server: BotToolServer): string[] {
  return Object.keys(('url' in server ? server.headers : server.env) ?? {}).sort()
}
