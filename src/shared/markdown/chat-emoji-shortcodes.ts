import type { Nodes, Root } from 'mdast'
import emojiNameData from './github-emoji-names.json'
import { isDetectedNativeChatPathLink } from '../native-chat/file-access/native-chat-file-link-tree'
import { routeNativeChatHref } from '../native-chat/file-access/native-chat-href-routing'
import { decodeURIComponentOrOriginal } from '../text/lenient-uri-decoding'

export const EMOJI_SHORTCODE_SOURCE = ':([a-z0-9_+-]+)(?=:)'
const SHORTCODE = new RegExp(EMOJI_SHORTCODE_SOURCE, 'g')
const NEXT_SHORTCODE = /:([a-z0-9_+-]+):/y
const LEADING_BLOCKED = /[\p{Script=Latin}0-9_/\\:=?+@-]/u
const TRAILING_BLOCKED = /[\p{Script=Latin}0-9_/\\:=@]/u
const WORD_CHAR = /[\p{Script=Latin}0-9_]/u
const COMBINING_MARK = /\p{M}/u
const PLAIN_AUTOLINK_TEXT = /^(?:https?:\/\/|mailto:|file:\/|sandbox:\/(?!\/)|www\.)\S+$/i

type EmojiReplacementSpan = readonly [
  rawStart: number,
  rawEnd: number,
  outStart: number,
  outEnd: number
]

export type EmojiShortcodeReplacement = {
  readonly value: string
  readonly rawLength: number
  readonly mapOffset: (rawOffset: number) => number
}

let emojiNames: ReadonlyMap<string, string> | undefined

export function getGitHubEmojiNames(): ReadonlyMap<string, string> {
  if (!emojiNames) {
    const names = new Map<string, string>()
    for (const [emoji, list] of Object.entries(emojiNameData)) {
      for (const name of list.split(' ')) {
        names.set(name, emoji)
      }
    }
    emojiNames = names
  }
  return emojiNames
}

export function isNativeChatFileHref(href: string): boolean {
  return routeNativeChatHref(href).kind === 'file'
}

function tryNormalizeUrl(value: string): string | null {
  try {
    return new URL(value).href
  } catch {
    return null
  }
}

export function isAutoLinkText(href: string, text: string): boolean {
  const trimmedHref = href.trim()
  const trimmedText = text.trim()
  if (trimmedText === trimmedHref) {
    return true
  }
  const lowerHref = trimmedHref.toLowerCase()
  const lowerText = trimmedText.toLowerCase()
  if (
    lowerText === lowerHref ||
    lowerHref === `http://${lowerText}` ||
    lowerHref === `https://${lowerText}` ||
    lowerHref === `mailto:${lowerText}`
  ) {
    return true
  }
  const decodedHref = decodeURIComponentOrOriginal(trimmedHref)
  const decodedText = decodeURIComponentOrOriginal(trimmedText)
  const lowerDecodedHref = decodedHref.toLowerCase()
  const lowerDecodedText = decodedText.toLowerCase()
  if (
    decodedText === decodedHref ||
    lowerDecodedText === lowerDecodedHref ||
    lowerDecodedHref === `http://${lowerDecodedText}` ||
    lowerDecodedHref === `https://${lowerDecodedText}` ||
    lowerDecodedHref === `mailto:${lowerDecodedText}`
  ) {
    return true
  }
  if (
    lowerHref.startsWith('http://') ||
    lowerHref.startsWith('https://') ||
    lowerHref.startsWith('file:') ||
    lowerHref.startsWith('mailto:')
  ) {
    const normalizedHref = tryNormalizeUrl(trimmedHref)
    const bareHost = !trimmedText.startsWith('@')
    if (
      normalizedHref !== null &&
      (tryNormalizeUrl(trimmedText) === normalizedHref ||
        (bareHost && tryNormalizeUrl(`http://${trimmedText}`) === normalizedHref) ||
        (bareHost && tryNormalizeUrl(`https://${trimmedText}`) === normalizedHref) ||
        tryNormalizeUrl(`mailto:${trimmedText}`) === normalizedHref)
    ) {
      return true
    }
  }
  return false
}

export function isPlainAutoLinkText(text: string): boolean {
  return PLAIN_AUTOLINK_TEXT.test(text.trim())
}

function codePointBefore(value: string, index: number): { char: string; start: number } {
  if (index >= 2) {
    const low = value.charCodeAt(index - 1)
    const high = value.charCodeAt(index - 2)
    if (low >= 0xdc00 && low <= 0xdfff && high >= 0xd800 && high <= 0xdbff) {
      return { char: value.slice(index - 2, index), start: index - 2 }
    }
  }
  return { char: value[index - 1]!, start: index - 1 }
}

function codePointAt(value: string, index: number): { char: string; end: number } {
  const cp = value.codePointAt(index)!
  const width = cp > 0xffff ? 2 : 1
  return { char: value.slice(index, index + width), end: index + width }
}

function isBlockedLeading(value: string, start: number): boolean {
  if (start === 0) {
    return false
  }
  let pos = start
  let prev = codePointBefore(value, pos)
  while (COMBINING_MARK.test(prev.char) && prev.start > 0) {
    pos = prev.start
    prev = codePointBefore(value, pos)
  }
  if (LEADING_BLOCKED.test(prev.char)) {
    return true
  }
  if (prev.char === '.' && prev.start > 0) {
    const beforeDot = codePointBefore(value, prev.start)
    return WORD_CHAR.test(beforeDot.char)
  }
  return false
}

function isBlockedTrailing(value: string, at: number): boolean {
  if (at >= value.length) {
    return false
  }
  const next = codePointAt(value, at)
  if (TRAILING_BLOCKED.test(next.char)) {
    return true
  }
  if (next.char === '.' && next.end < value.length) {
    return WORD_CHAR.test(codePointAt(value, next.end).char)
  }
  return false
}

function mapOffsetWithSpans(spans: readonly EmojiReplacementSpan[], rawOffset: number): number {
  let rawCursor = 0
  let outCursor = 0
  for (const [rawStart, rawEnd, outStart, outEnd] of spans) {
    if (rawOffset < rawStart) {
      return outCursor + (rawOffset - rawCursor)
    }
    if (rawOffset < rawEnd) {
      return outStart
    }
    rawCursor = rawEnd
    outCursor = outEnd
  }
  return outCursor + (rawOffset - rawCursor)
}

function scanChatEmojiShortcodes(
  value: string,
  trackSpans: boolean
): EmojiShortcodeReplacement | null {
  if (!value.includes(':')) {
    return null
  }
  const names = getGitHubEmojiNames()
  let out = ''
  let cursor = 0
  let skipUntil = 0
  let spans: EmojiReplacementSpan[] | null = null
  for (const match of value.matchAll(SHORTCODE)) {
    const start = match.index
    if (start < cursor || start < skipUntil) {
      continue
    }
    if (isBlockedLeading(value, start)) {
      continue
    }
    // Consume an adjacent chain (`:rocket::tada:` or `:rocket::octocat:`) in one pass so scanning stays linear.
    let at = start + match[0].length + 1
    const firstEmoji = names.get(match[1])
    let hasKnown = firstEmoji !== undefined
    let replacement = firstEmoji ?? value.slice(start, at)
    let chainSpans: EmojiReplacementSpan[] | null = null
    if (trackSpans && firstEmoji !== undefined) {
      chainSpans = [[start, at, 0, firstEmoji.length]]
    }
    while (at < value.length && value[at] === ':') {
      NEXT_SHORTCODE.lastIndex = at
      const next = NEXT_SHORTCODE.exec(value)
      if (!next) {
        break
      }
      const nextEnd = at + next[0].length
      const nextEmoji = names.get(next[1])
      if (nextEmoji !== undefined) {
        hasKnown = true
        if (trackSpans) {
          chainSpans ??= []
          chainSpans.push([at, nextEnd, replacement.length, replacement.length + nextEmoji.length])
        }
        replacement += nextEmoji
      } else {
        replacement += next[0]
      }
      at = nextEnd
    }
    if (!hasKnown || isBlockedTrailing(value, at)) {
      skipUntil = at
      continue
    }
    const prefix = value.slice(cursor, start)
    const outBase = out.length + prefix.length
    out += prefix + replacement
    if (trackSpans && chainSpans) {
      spans ??= []
      for (const [rawStart, rawEnd, relStart, relEnd] of chainSpans) {
        spans.push([rawStart, rawEnd, outBase + relStart, outBase + relEnd])
      }
    }
    cursor = at
  }
  if (cursor === 0) {
    return null
  }
  const finalValue = out + value.slice(cursor)
  const finalSpans = spans ?? []
  return {
    value: finalValue,
    rawLength: value.length,
    mapOffset: (rawOffset) => mapOffsetWithSpans(finalSpans, rawOffset)
  }
}

/** Replaces standard `:shortcode:` emoji in chat prose while leaving code-like tokens literal. */
export function replaceChatEmojiShortcodes(value: string): string {
  return scanChatEmojiShortcodes(value, false)?.value ?? value
}

/** Replaces `:shortcode:` emoji and returns an offset mapper back to the original string, or null if unchanged. */
export function replaceChatEmojiShortcodesWithOffsets(
  value: string
): EmojiShortcodeReplacement | null {
  return scanChatEmojiShortcodes(value, true)
}

function isSkippedMdastNode(node: Nodes): boolean {
  if (node.type === 'link') {
    if (isDetectedNativeChatPathLink(node) || isNativeChatFileHref(node.url)) {
      return true
    }
    const only = node.children.length === 1 ? node.children[0] : undefined
    return only?.type === 'text' && isAutoLinkText(node.url, only.value)
  }
  const candidate: { type: string; tag?: unknown; children?: Nodes[] } = node
  if (candidate.type === 'htmlSpan') {
    if (candidate.tag === 'kbd') {
      return true
    }
    if (candidate.tag === 'span' && candidate.children?.length === 1) {
      const only = candidate.children[0]
      return only?.type === 'text' && isPlainAutoLinkText(only.value)
    }
  }
  return false
}

function isMdastNode(value: unknown): value is Nodes {
  return (
    typeof value === 'object' && value !== null && 'type' in value && typeof value.type === 'string'
  )
}

/** Replaces `:shortcode:` emoji in mdast prose text nodes; code, math, kbd, file links, and bare autolinks stay literal. */
export function replaceMdastEmojiShortcodes(tree: Root): void {
  const stack: Nodes[] = [tree]
  for (let node = stack.pop(); node; node = stack.pop()) {
    if (node.type === 'text') {
      node.value = replaceChatEmojiShortcodes(node.value)
    } else if ('children' in node && !isSkippedMdastNode(node)) {
      for (let i = node.children.length - 1; i >= 0; i -= 1) {
        stack.push(node.children[i])
      }
      // Mobile `<details>` stores its `<summary>` phrasing nodes separately from `children`.
      if ('summary' in node && Array.isArray(node.summary)) {
        for (let i = node.summary.length - 1; i >= 0; i -= 1) {
          const entry: unknown = node.summary[i]
          if (isMdastNode(entry)) {
            stack.push(entry)
          }
        }
      }
    }
  }
}
