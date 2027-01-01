// What a server runs or reaches, as text that may land in a log. Each word of a start command is
// shown exactly as it runs or, when it may hold a key, left out whole: a cut inside a word is a
// guess, and a wrong one shows the key or hides something else unnoticed.
import { botToolNameFromCommand, type BotToolServer } from '../bot-tools'
import { withoutPastedWindowsPathWrapping } from '../file-access/typed-wsl-host-path'

const KEY_NAME = String.raw`(?:key|token|secret|pass|pwd|credential|auth(?!ors?\b)|bearer|cookie|(?<![a-z])pat(?![a-z]))[\w.-]*`
const KEY_FLAG = new RegExp(`^-[^=\\s]*${KEY_NAME}$`, 'i')
const KEY_WORD = new RegExp(`^/?[\\w.-]*${KEY_NAME}$`, 'i')
/** A `-e NAME` after it only passes a variable on; elsewhere the value may follow. */
const CONTAINER = /(?:^|[\\/])(?:docker|podman)(?:\.exe)?$/i
const HEADER_FLAG = /^(?:-H|--(?:[\w-]*-)?headers?)$/
const MAY_HOLD_KEY = [
  // A key's name with a value after it, anywhere: `--token=…`, `"token": …`, `--token …`.
  new RegExp(`${KEY_NAME}(?:["']?\\s*=|["']\\s*:|:?\\s)\\s*["']?\\S`, 'i'),
  // Not after a path: that is an image and its tag.
  new RegExp(`(?<![\\w./-])/?[\\w.-]*${KEY_NAME}:\\S`, 'i'),
  /\b(?:sk-|gh[opsu]_|github_pat_|glpat-|xox[a-z]-|AKIA)[\w-]{8,}/,
  /(?<!\S)(?:-H(?:[=\s]|[^\s=]*:)|--(?:[\w-]*-)?headers?[=\s])\s*\S/,
  // `name:password@`, but no drive, package alias or image digest.
  /(?<![\w./@-])(?![a-z]:[\\/](?:[^@]|(?<=[\\/])@)*$|(?:[\w.-]+@)?(?:npm|jsr):)[\w.@-]*:(?!\/\/).+@(?!sha256:)/is
]
/** An address with a sign-in or more than a path; a scope or a version in the path is neither. */
const FULL_ADDRESS = /(?<!\bfile):\/\/.*[?#@]/s
const PLAIN_ADDRESS =
  /^(?:--[\w-]+=)?(?:https?:\/\/[\w.-]+(?:\/@?[\w.-]+)*\/?|git\+(?:https?|ssh):\/\/(?:git@)?[\w.-]+(?:\/[\w.-]+)+(?:@[\w.-]+)?)$/

function mayHoldKey(words: readonly string[], i: number): boolean {
  const word = words[i]!
  const [before = '', previous = ''] = [words[i - 2], words[i - 1]]
  return (
    KEY_FLAG.test(previous) ||
    (HEADER_FLAG.test(previous) && /[:=\s]/.test(word)) ||
    // Two words for a name and its value.
    (!word.startsWith('-') &&
      ((HEADER_FLAG.test(before) && !/[:=\s]/.test(previous)) ||
        (i > 1 &&
          KEY_WORD.test(previous) &&
          !(
            /^(?:-e|--env)$/.test(before) &&
            words.slice(0, i - 2).some((earlier) => CONTAINER.test(earlier))
          )))) ||
    MAY_HOLD_KEY.some((pattern) => pattern.test(word)) ||
    (FULL_ADDRESS.test(word) && !PLAIN_ADDRESS.test(word))
  )
}

/** What can't be seen, or passes for a plain space, spelled out. */
export const visibleText = (text: string): string =>
  text.replace(
    /[^\p{L}\p{M}\p{N}\p{P}\p{S} ]|\p{Default_Ignorable_Code_Point}|\u2800/gu,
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
    const shown = mayHoldKey([pathname], 0) ? origin : origin + pathname
    const more = href.length - shown.length
    return { text: more ? `${shown} ${hide('rest of the address', more)}` : shown, hidden }
  }
  const words = [server.command, ...server.args].map((word, i, all) =>
    mayHoldKey(all, i)
      ? hide(i === 0 ? 'start command' : `argument ${i}`, word.length)
      : shownWord(word)
  )
  return { text: words.join(' '), hidden }
}

/** Whether its name was made up from a word that may hold a key, as from the first in `docs KEY`. */
export function isNamedAfterKey(server: BotToolServer): boolean {
  if ('url' in server) {
    return false
  }
  const words = [server.command, ...server.args]
  // Replaced, not left out: what a word says depends on the one before it. Neither stand-in makes a name.
  const plain = words.map((word, i) =>
    mayHoldKey(words, i) ? (word.startsWith('-') ? '-=' : '=') : word
  )
  const nameOf = ([command, ...args]: string[], quote: string): string =>
    botToolNameFromCommand([`${quote}${command}${quote}`, ...args])
  // The name was made before a pasted Windows path lost its quotes, which change it.
  const quoted = withoutPastedWindowsPathWrapping(`"${server.command}"`) === server.command
  return (quoted ? ['', '"'] : ['']).some((quote) => {
    const made = nameOf(words, quote)
    // A taken name of 64 letters is cut for its `-2`.
    return server.name.startsWith(made.slice(0, 56)) && made !== nameOf(plain, quote)
  })
}

/** The names of a server's headers or environment values, never the values. */
export function mcpServerKeyNames(server: BotToolServer): string[] {
  return Object.keys(('url' in server ? server.headers : server.env) ?? {}).sort()
}
