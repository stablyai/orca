// Local images a visual names by path: where the page names them, and the page with them filled in.

import {
  DecodingMode,
  EntityDecoder,
  htmlDecodeTree,
  replaceCodePoint
} from 'entities/lib/decode.js'
import { NATIVE_CHAT_VISUAL_IMAGE_EXTENSION } from './native-chat-visual-image-extension'
import {
  isNativeChatVisualImageSrc,
  stripNativeChatVisualImageQuery
} from './native-chat-visual-image-source'

// Uses filled in per page; later ones keep their path, so a page repeating one name can't multiply its size.
const MAX_REFS = 256
// Attributes whose value is a URL the page draws; others (alt, title, data) may mention a file without showing it.
const IMAGE_ATTRIBUTES = new Set(['src', 'href', 'xlink:href', 'poster', 'background', 'data-src'])
const NON_IMAGE_HREF_TAGS = new Set(['a', 'link', 'area'])
const TAG_NAME = /^<([A-Za-z][A-Za-z0-9:-]*)/
const ATTRIBUTE = /\s([^\s"'<>/=]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g
// Non-breaking spaces belong to the filename, including when spelled &nbsp;.
const CSS_URL = /url\([ \t\n\f\r]*(?:"([^"]*)"|'([^']*)'|([^"'() \t\n\f\r]*))[ \t\n\f\r]*\)/gi
// Whole comment and string tokens, escapes included, so a `don't` in a comment or an empty string never shifts which quotes pair up.
const SCRIPT_TOKEN = /\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|(["'`])((?:\\[\s\S]|(?!\1)[^\\])*)\1/g
// Quoted values inside a string that holds markup, such as a template building `<img src="…">`.
const INNER_QUOTED = /(["'])([^"'\\\r\n<>]*)\1/g
const CSS_COMMENT = /\/\*[\s\S]*?(?:\*\/|$)/g
// Elements whose content is text, so markup inside them never draws.
const TEXT_ELEMENTS = /^<(script|style|textarea|title|xmp|noembed|noframes)[\s/>]/i

/** CSS with comments blanked in place, so offsets still match the page. */
function withoutCssComments(css: string): string {
  return css.replace(CSS_COMMENT, (comment) => ' '.repeat(comment.length))
}

/** `start`/`end` bound the path itself, inside any quotes or `url()`. */
type NativeChatVisualImageRef = { start: number; end: number; src: string }

function collect(
  refs: NativeChatVisualImageRef[],
  text: string,
  offset: number,
  pattern: RegExp,
  accept: (match: RegExpMatchArray) => string | undefined
): void {
  for (const match of text.matchAll(pattern)) {
    if (refs.length >= MAX_REFS) {
      return
    }
    const src = accept(match)
    if (src !== undefined && isNativeChatVisualImageSrc(src)) {
      const start = offset + match.index + match[0].lastIndexOf(src)
      refs.push({ start, end: start + src.length, src })
    }
  }
}

const cssUrl = (match: RegExpMatchArray): string | undefined => match[1] ?? match[2] ?? match[3]

/** Collect local image URLs from an HTML `srcset` attribute, preserving each candidate's exact span. */
function collectSrcset(refs: NativeChatVisualImageRef[], value: string, offset: number): void {
  const token = /[^ \t\n\f\r,][^ \t\n\f\r]*/g
  for (let match = token.exec(value); match && refs.length < MAX_REFS; match = token.exec(value)) {
    const raw = match[0]
    const candidate = raw.replace(/,+$/, '')
    if (isNativeChatVisualImageSrc(candidate)) {
      const start = offset + match.index
      refs.push({ start, end: start + candidate.length, src: candidate })
    }
    if (candidate.length === raw.length) {
      const comma = value.indexOf(',', token.lastIndex)
      token.lastIndex = comma === -1 ? value.length : comma + 1
    }
  }
}

function decodeImageAttribute(raw: string, offset: number) {
  let amp = raw.indexOf('&')
  let replacement = ''
  const decoder = new EntityDecoder(htmlDecodeTree, (code, size) => {
    // The decoder overflows on long digit runs, including valid zero-padded references.
    if (!Number.isFinite(code)) {
      const digits = raw.slice(amp + 2, amp + size).replace(/;$/, '')
      code = replaceCodePoint(Number(`0${digits}`))
    }
    replacement += String.fromCodePoint(code)
  })
  const readEntity = () => {
    replacement = ''
    decoder.startEntity(DecodingMode.Attribute)
    const length = decoder.write(raw, amp + 1)
    const consumed = length < 0 ? decoder.end() : length
    if (!consumed) {
      replacement = '&'
    }
    return consumed || 1
  }

  let value = ''
  let source = 0
  while (amp !== -1) {
    const length = readEntity()
    value += raw.slice(source, amp) + replacement
    source = amp + length
    amp = raw.indexOf('&', source)
  }
  const lastEntityEnd = offset + value.length
  value += raw.slice(source)

  // Only boundaries between entities need another look. Matches arrive in source order.
  amp = raw.indexOf('&')
  let shift = 0
  const rawIndex = (index: number) => {
    if (index >= lastEntityEnd) {
      return index + raw.length - value.length
    }
    while (amp !== -1 && offset + amp - shift < index) {
      const length = readEntity()
      shift += length - replacement.length
      amp = raw.indexOf('&', amp + length)
    }
    return index + shift
  }
  return { value, rawIndex }
}

function collectAttributes(refs: NativeChatVisualImageRef[], tag: string, offset: number): void {
  const tagName = TAG_NAME.exec(tag)?.[1].toLowerCase()
  for (const match of tag.matchAll(ATTRIBUTE)) {
    if (refs.length >= MAX_REFS) {
      return
    }
    const name = match[1].toLowerCase()
    if (name !== 'style' && name !== 'srcset' && !IMAGE_ATTRIBUTES.has(name)) {
      continue
    }
    if ((name === 'href' || name === 'xlink:href') && tagName && NON_IMAGE_HREF_TAGS.has(tagName)) {
      continue
    }
    const raw = match[2] ?? match[3] ?? match[4]
    const valueStart = offset + match.index + match[0].lastIndexOf(raw)
    const decoded = raw.includes('&') ? decodeImageAttribute(raw, valueStart) : null
    const value = decoded?.value ?? raw
    const first = refs.length
    if (name === 'style') {
      collect(refs, withoutCssComments(value), valueStart, CSS_URL, cssUrl)
    } else if (name === 'srcset') {
      collectSrcset(refs, value, valueStart)
    } else {
      let start = 0
      let end = value.length
      while (start < end && value[start] <= ' ') {
        start++
      }
      while (start < end && value[end - 1] <= ' ') {
        end--
      }
      const src = value.slice(start, end)
      if (isNativeChatVisualImageSrc(src)) {
        refs.push({ start: valueStart + start, end: valueStart + end, src })
      }
    }
    if (decoded) {
      for (let i = first; i < refs.length; i++) {
        const ref = refs[i]
        ref.start = decoded.rawIndex(ref.start)
        ref.end = decoded.rawIndex(ref.end)
      }
    }
  }
}

// A script's paths are as likely captions or URL parts as sources; only file: URLs count there.
const isFileUrl = (value: string): boolean => /^file:\/\//i.test(value)

function collectScript(refs: NativeChatVisualImageRef[], script: string, offset: number): void {
  for (const match of script.matchAll(SCRIPT_TOKEN)) {
    const value = match[2]
    if (value === undefined) {
      continue
    }
    const valueStart = offset + match.index + 1
    if (isFileUrl(value) && isNativeChatVisualImageSrc(value)) {
      refs.push({ start: valueStart, end: valueStart + value.length, src: value })
    } else {
      collect(refs, value, valueStart, INNER_QUOTED, (inner) =>
        isFileUrl(inner[2]) ? inner[2] : undefined
      )
    }
  }
}

/** Whether a `<script>` tag runs as code; data blocks (JSON and such) only hold text. */
function isJavaScript(tag: string): boolean {
  const type = /\stype\s*=\s*["']?([^"'\s>]*)/i.exec(tag)?.[1].toLowerCase()
  return !type || type === 'module' || /^(?:text|application)\/(?:java|ecma)script$/.test(type)
}

/** The index of the `>` that ends the tag opened at `start`, past quoted values; -1 when it never ends. */
function tagEnd(html: string, start: number): number {
  for (let at = start + 1; at < html.length; at += 1) {
    const char = html[at]
    if (char === '>') {
      return at
    }
    if (char === '"' || char === "'") {
      at = html.indexOf(char, at + 1)
      if (at === -1) {
        return -1
      }
    }
  }
  return -1
}

/**
 * Image paths in image attributes and CSS `url()`, and absolute ones in script strings, in document
 * order. One pass: comments and text between tags are skipped, never scanned.
 */
export function findNativeChatVisualImageRefs(html: string): NativeChatVisualImageRef[] {
  const refs: NativeChatVisualImageRef[] = []
  let at = html.indexOf('<')
  while (at !== -1) {
    if (html.startsWith('<!--', at)) {
      const close = html.indexOf('-->', at + 4)
      at = close === -1 ? -1 : html.indexOf('<', close + 3)
      continue
    }
    if (!/[A-Za-z]/.test(html.charAt(at + 1))) {
      at = html.indexOf('<', at + 1)
      continue
    }
    const end = tagEnd(html, at)
    if (end === -1) {
      break
    }
    collectAttributes(refs, html.slice(at, end + 1), at)
    const element = TEXT_ELEMENTS.exec(html.slice(at, at + 10))?.[1].toLowerCase()
    let next = end + 1
    if (element) {
      const closing = new RegExp(`</${element}\\s*>`, 'gi')
      closing.lastIndex = next
      const close = closing.exec(html)
      const body = html.slice(next, close ? close.index : html.length)
      if (element === 'style') {
        collect(refs, withoutCssComments(body), next, CSS_URL, cssUrl)
      } else if (element === 'script' && isJavaScript(html.slice(at, end + 1))) {
        collectScript(refs, body, next)
      }
      next = close ? closing.lastIndex : html.length
    }
    at = refs.length < MAX_REFS ? html.indexOf('<', next) : -1
  }
  return refs.slice(0, MAX_REFS)
}

export type NativeChatVisualImageFailure =
  | 'not_found'
  | 'not_an_image'
  | 'too_large'
  | 'unavailable'

export type NativeChatVisualImageRead =
  | { ok: true; revision: string; uri: string; bytes: number }
  | { ok: false; reason: NativeChatVisualImageFailure }

/** What a placeholder says for each failure, in the reader's language. */
export type NativeChatVisualImageLabels = Readonly<Record<NativeChatVisualImageFailure, string>>

function escapeXml(text: string): string {
  return text.replace(
    /[<>&"']/g,
    (char) =>
      ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[char] ?? char
  )
}

function displayName(src: string): string {
  const bare = NATIVE_CHAT_VISUAL_IMAGE_EXTENSION.test(src)
    ? src
    : stripNativeChatVisualImageQuery(src) || src
  // By code point, so an emoji is never split.
  const name = Array.from(bare.split(/[\\/]/).pop() ?? bare)
  return name.length > 40
    ? `${name.slice(0, 18).join('')}…${name.slice(-18).join('')}`
    : name.join('')
}

const PLACEHOLDER_HEAD =
  '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="120" viewBox="0 0 320 120" font-family="system-ui,-apple-system,sans-serif" font-size="13"><rect x="0.5" y="0.5" width="319" height="119" rx="8" fill="#8881" stroke="#8888" stroke-dasharray="4 3"/>'

function svgDataUri(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg).replace(/['()]/g, (char) => `%${char.charCodeAt(0).toString(16)}`)}`
}

/** A visible stand-in that names the file and why it isn't shown; safe inside any quote or `url()`. */
function nativeChatVisualImagePlaceholder(src: string, message: string): string {
  const svg = `${PLACEHOLDER_HEAD}<g fill="none" stroke="#888" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" transform="translate(148 24)"><rect x="2" y="2" width="20" height="20" rx="3"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m22 15-5-5L6 21M2 2l20 20"/></g><text x="160" y="74" text-anchor="middle" fill="#888" font-weight="600">${escapeXml(message)}</text><text x="160" y="94" text-anchor="middle" fill="#888">${escapeXml(displayName(src))}</text></svg>`
  return svgDataUri(svg)
}

/** Whether an image source is the stand-in for an image that could not be shown. */
export function isNativeChatVisualImagePlaceholder(src: string): boolean {
  return src.startsWith(svgDataUri(PLACEHOLDER_HEAD))
}

/** The page with each named image replaced by its data URI, or a placeholder for any read that failed or wasn't made. */
export function composeNativeChatVisualImages(
  html: string,
  refs: readonly NativeChatVisualImageRef[],
  reads: ReadonlyMap<string, NativeChatVisualImageRead>,
  labels: NativeChatVisualImageLabels
): string {
  const sources = new Map<string, string>()
  const parts: string[] = []
  let cursor = 0
  for (const ref of refs) {
    let source = sources.get(ref.src)
    if (source === undefined) {
      // Past the per-page count nothing was read.
      const read = reads.get(ref.src) ?? { ok: false, reason: 'unavailable' }
      source = read.ok ? read.uri : nativeChatVisualImagePlaceholder(ref.src, labels[read.reason])
      sources.set(ref.src, source)
    }
    parts.push(html.slice(cursor, ref.start), source)
    cursor = ref.end
  }
  parts.push(html.slice(cursor))
  return parts.join('')
}

function decodeHtmlEntities(value: string): string {
  return value.replace(
    /&(?:amp|quot|apos|lt|gt|#(\d+)|#x([0-9a-fA-F]+));/g,
    (entity, dec?: string, hex?: string) => {
      if (dec !== undefined || hex !== undefined) {
        const codePoint = Number.parseInt(dec ?? hex ?? '', dec !== undefined ? 10 : 16)
        if (Number.isInteger(codePoint) && codePoint > 0 && codePoint <= 0x10ffff) {
          try {
            return String.fromCodePoint(codePoint)
          } catch {
            return entity
          }
        }
        return entity
      }
      return (
        { '&amp;': '&', '&quot;': '"', '&apos;': "'", '&lt;': '<', '&gt;': '>' }[entity] ?? entity
      )
    }
  )
}

/** Literal http(s) anchor hrefs in the raw pre-inlining HTML; isolated visuals may open only these. */
export function extractNativeChatVisualStaticLinks(html: string): ReadonlySet<string> {
  const links = new Set<string>()
  let at = html.indexOf('<')
  while (at !== -1) {
    if (html.startsWith('<!--', at)) {
      const close = html.indexOf('-->', at + 4)
      at = close === -1 ? -1 : html.indexOf('<', close + 3)
      continue
    }
    if (!/[A-Za-z]/.test(html.charAt(at + 1))) {
      at = html.indexOf('<', at + 1)
      continue
    }
    const end = tagEnd(html, at)
    if (end === -1) {
      break
    }
    const tag = html.slice(at, end + 1)
    const tagName = TAG_NAME.exec(tag)?.[1].toLowerCase()
    if (tagName === 'a') {
      for (const match of tag.matchAll(ATTRIBUTE)) {
        if (match[1].toLowerCase() !== 'href') {
          continue
        }
        const raw = decodeHtmlEntities((match[2] ?? match[3] ?? match[4] ?? '').trim())
        try {
          const parsed = new URL(raw)
          if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
            links.add(parsed.href)
          }
        } catch {
          // Relative or non-URL hrefs cannot open externally.
        }
      }
    }
    let next = end + 1
    const element = TEXT_ELEMENTS.exec(html.slice(at, at + 10))?.[1].toLowerCase()
    if (element) {
      const closing = new RegExp(`</${element}\\s*>`, 'gi')
      closing.lastIndex = next
      const close = closing.exec(html)
      next = close ? closing.lastIndex : html.length
    }
    at = html.indexOf('<', next)
  }
  return links
}
