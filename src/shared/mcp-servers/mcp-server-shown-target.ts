// What a server runs or reaches, as text that may land in a log: no saved value, no name and
// password in an address nor what follows its `?`, and `•••` for an argument that looks like a key.
import type { BotToolServer } from '../bot-tools'
import { isSafeDisplayText } from '../text/display-text-safety'

export const MCP_HIDDEN_PART = '•••'

const SECRET_NAME = /key|token|secret|pass|pwd|credential|auth(?!ors?\b)|bearer|cookie|\bpat\b/i
const HEADER_FLAG = /^(?:-H|--headers?)$/
const HEADER_WORD = /^(?:-H.+|--headers?)$/
const NAMED_VALUE = /^(-{0,2}[\w.-]+)(=|:\s*)(?=.)/
const SECRET_ASSIGNMENT =
  /([\w-]*(?:key|token|secret|pass|pwd|credential)[\w-]*=)("[^"]*"|'[^']*'|[^\s;&|]+)/gi
const KNOWN_TOKEN = /\b(?:sk-|gh[opsu]_|github_pat_|glpat-|xox[a-z]-|AKIA)[\w-]{8,}/g

/** An address alone in its argument, or after `--name=`. */
const WHOLE_ADDRESS = /^(?:-{0,2}[\w.-]+=)?[a-z][a-z0-9+.-]*:\/\//i
/** A name and password before the host; one with `/`, `?` or `#` in it only after `name:`, not a port. */
const SIGN_IN_PART = /(:\/\/)(?:[^/?#]*|[^\s/?#:@[]*:(?!\d+(?:[/?#]|$)).*?)@/s

/** Cut by its parts, since a quote or a space may stand in any of them. */
const hideInAddress = (url: string): string =>
  url.replace(SIGN_IN_PART, `$1${MCP_HIDDEN_PART}@`).replace(/[?#].*$/s, `?${MCP_HIDDEN_PART}`)

function hideInText(text: string): string {
  return (WHOLE_ADDRESS.test(text) ? hideInAddress(text) : text)
    .replace(/(:\/\/)[^\s/?#"']*@/g, `$1${MCP_HIDDEN_PART}@`)
    .replace(/(:\/\/[^\s?#"']*)[?#][^\s"']*/g, `$1?${MCP_HIDDEN_PART}`)
    .replace(SECRET_ASSIGNMENT, `$1${MCP_HIDDEN_PART}`)
    .replace(KNOWN_TOKEN, MCP_HIDDEN_PART)
}

function hideInArgument(arg: string, previous: string): string {
  const named = NAMED_VALUE.exec(arg)
  if (
    named &&
    (SECRET_NAME.test(named[1]!) || HEADER_WORD.test(named[1]!) || HEADER_FLAG.test(previous))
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
    return visibleText(hideInText(server.url))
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
