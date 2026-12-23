// What a server runs or reaches, as text that may land in a log. Each word of a start command is
// shown exactly as it runs or, when it may hold a key, left out whole: a cut inside a word is a
// guess, and a wrong one shows the key or hides something else unnoticed.
import type { BotToolServer } from '../bot-tools'

const KEY_NAME = String.raw`(?:key|token|secret|pass|pwd|credential|auth(?!ors?\b)|bearer|cookie|(?<![a-z])pat(?![a-z]))[\w.-]*`
const KEY_FLAG = new RegExp(`^-[^=\\s]*${KEY_NAME}$`, 'i')
const HEADER_FLAG = /^(?:-H|--headers?)$/
const MAY_HOLD_KEY = [
  // A key's name with a value after it, anywhere: `--token=…`, `"token": …`, `--token …`.
  new RegExp(`${KEY_NAME}(?:["']?\\s*=|["']\\s*:|:?\\s)\\s*["']?\\S`, 'i'),
  // Not after a `/`: that is an image and its tag.
  new RegExp(`(?<![\\w./-])[\\w.-]*${KEY_NAME}:\\S`, 'i'),
  /\b(?:sk-|gh[opsu]_|github_pat_|glpat-|xox[a-z]-|AKIA)[\w-]{8,}/,
  /(?<!\S)(?:-H(?:[=\s]|[^\s=]*:)|--headers?[=\s])\s*\S/,
  // An address with a sign-in or more than a path, and `name:password@` without one.
  /(?<!\bfile):\/\/.*[?#@]/s,
  /(?<![\w./@-])(?!npm:|jsr:)[\w.-]{2,}:(?!\/\/).+@(?!sha256:)/s
]
const REPOSITORY = /^(?:--[\w-]+=)?git\+(?:https?|ssh):\/\/(?:git@)?[\w.-]+\/[\w./-]+(?:@[\w.-]+)?$/

const mayHoldKey = (word: string, previous = ''): boolean =>
  KEY_FLAG.test(previous) ||
  (HEADER_FLAG.test(previous) && /[:=]/.test(word)) ||
  (!REPOSITORY.test(word) && MAY_HOLD_KEY.some((pattern) => pattern.test(word)))

/** What can't be seen, or passes for a plain space, spelled out. */
export const visibleText = (text: string): string =>
  text.replace(
    /[^\p{L}\p{M}\p{N}\p{P}\p{S} ]/gu,
    (char) => `\\u{${char.codePointAt(0)!.toString(16)}}`
  )

/** Quoted unless plain, so a word can't pass for two, for a line of its own or for a hidden one. */
const shownWord = (word: string): string =>
  /^[\w@%+=:,./?-]+$/.test(word) ? word : visibleText(JSON.stringify(word))

/** `hidden` names each part that is left out of `text` because it may hold a key. */
export function shownMcpServerTarget(server: BotToolServer): { text: string; hidden: string[] } {
  const hidden: string[] = []
  const hide = (what: string, length: number): string => {
    hidden.push(what)
    return `[${what} hidden, ${length} characters]`
  }
  if ('url' in server) {
    const { href, origin, pathname } = new URL(server.url)
    const shown = mayHoldKey(pathname) ? origin : origin + pathname
    const more = href.length - shown.length
    return { text: more ? `${shown} ${hide('rest of the address', more)}` : shown, hidden }
  }
  const words = [server.command, ...server.args].map((word, i, all) =>
    mayHoldKey(word, all[i - 1])
      ? hide(i === 0 ? 'start command' : `argument ${i}`, word.length)
      : shownWord(word)
  )
  return { text: words.join(' '), hidden }
}

/** The names of a server's headers or environment values, never the values. */
export function mcpServerKeyNames(server: BotToolServer): string[] {
  return Object.keys(('url' in server ? server.headers : server.env) ?? {}).sort()
}
