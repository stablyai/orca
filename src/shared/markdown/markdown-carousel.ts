import { isWindowsAbsolutePathLike } from '../file-access/cross-platform-path'
import { createMarkdownFenceTracker, forEachMarkdownLine } from './markdown-fence-scanner'

export type MarkdownCarouselImage = {
  src: string
  alt: string
  title?: string
}

const SLIDE_SEPARATOR_PATTERN = /^<!--\s*slide\s*-->$/i
const CAROUSEL_CLASS_PATTERN = /(?:^|\s)language-carousel(?:\s|$)/i
const SAFE_IMAGE_SCHEME_PATTERN = /^(?:https?|file):/i
const NATIVE_WINDOWS_PATH = /^(?:[A-Za-z]:\\|\\\\)(?!\\)/
const PARENTHESIZED_WINDOWS_FOLDER = /\\\([^()<>/\\\s]+\)(?=[/\\])/y
const PARENTHESIZED_WINDOWS_FOLDER_WITH_SPACES = /\\\([^()<>/\\\r\n]+\)(?=[/\\])/y
const OPTIONAL_LINE_SPACE_PATTERN = /[ \t]*(?:\r\n?|\n)?[ \t]*/y
const MARKDOWN_ESCAPE_OR_ENTITY_PATTERN =
  /\\([!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~])|&(?:#([0-9]{1,7})|#[xX]([0-9a-fA-F]{1,6})|([A-Za-z][A-Za-z0-9]{1,31}));/g

const NAMED_CHARACTER_REFERENCES: Readonly<Record<string, string>> = {
  amp: '&',
  AMP: '&',
  lt: '<',
  LT: '<',
  gt: '>',
  GT: '>',
  quot: '"',
  QUOT: '"',
  apos: "'",
  nbsp: '\u00A0',
  colon: ':',
  semi: ';',
  sol: '/',
  bsol: '\\',
  num: '#',
  percnt: '%',
  lpar: '(',
  rpar: ')',
  lsqb: '[',
  rsqb: ']',
  comma: ',',
  period: '.',
  plus: '+',
  equals: '=',
  quest: '?',
  excl: '!',
  commat: '@',
  tilde: '~',
  grave: '`',
  Tab: '\t',
  NewLine: '\n',
  copy: '\u00A9',
  mdash: '\u2014',
  ndash: '\u2013',
  hellip: '\u2026'
}

export function isMarkdownCarouselLanguage(language?: string | null): boolean {
  return language?.trim().split(/\s+/)[0]?.toLowerCase() === 'carousel'
}

export function hasMarkdownCarouselCodeClass(value: unknown): boolean {
  return typeof value === 'string' && CAROUSEL_CLASS_PATTERN.test(value)
}

/** Decode CommonMark ASCII backslash escapes and character references in a single pass. */
function unescapeMarkdownString(value: string): string {
  if (!value.includes('\\') && !value.includes('&')) {
    return value
  }
  return value.replace(
    MARKDOWN_ESCAPE_OR_ENTITY_PATTERN,
    (match, escaped?: string, decimal?: string, hex?: string, named?: string) => {
      if (escaped !== undefined) {
        return escaped
      }
      if (decimal !== undefined || hex !== undefined) {
        const cp = Number.parseInt(decimal ?? hex!, decimal !== undefined ? 10 : 16)
        return cp <= 0 || cp > 0x10_ffff || (cp >= 0xd800 && cp <= 0xdfff)
          ? '\uFFFD'
          : String.fromCodePoint(cp)
      }
      return named && Object.hasOwn(NAMED_CHARACTER_REFERENCES, named)
        ? NAMED_CHARACTER_REFERENCES[named]!
        : match
    }
  )
}

function skipOptionalLineEndingSpace(value: string, start: number): number {
  OPTIONAL_LINE_SPACE_PATTERN.lastIndex = start
  OPTIONAL_LINE_SPACE_PATTERN.exec(value)
  return OPTIONAL_LINE_SPACE_PATTERN.lastIndex
}

function parseImageAlt(slide: string): { alt: string; nextIndex: number } | null {
  if (!slide.startsWith('![')) {
    return null
  }
  let depth = 1
  for (let index = 2; index < slide.length; index += 1) {
    const ch = slide[index]
    if (ch === '\\' && index + 1 < slide.length) {
      index += 1
    } else if (ch === '[') {
      depth += 1
    } else if (ch === ']') {
      depth -= 1
      if (depth === 0) {
        return { alt: unescapeMarkdownString(slide.slice(2, index)), nextIndex: index + 1 }
      }
    }
  }
  return null
}

function startsWindowsRouteGroup(value: string, index: number, allowSpaces = false): boolean {
  const pattern = allowSpaces
    ? PARENTHESIZED_WINDOWS_FOLDER_WITH_SPACES
    : PARENTHESIZED_WINDOWS_FOLDER
  pattern.lastIndex = index
  return pattern.test(value)
}

function unescapeImageDestination(rawUrl: string): string {
  if (!NATIVE_WINDOWS_PATH.test(rawUrl)) {
    return unescapeMarkdownString(rawUrl)
  }

  const protectedUrl = rawUrl.replace(/\\{1,2}/g, (slashes, index: number) => {
    if (slashes.length === 2) {
      // Only a literal UNC root needs both backslashes after Markdown decoding.
      return index === 0 ? slashes.repeat(2) : slashes
    }
    const next = rawUrl[index + 1]
    if (next === ')' || (next === '(' && !startsWindowsRouteGroup(rawUrl, index, true))) {
      return slashes
    }
    return '\\\\'
  })
  return unescapeMarkdownString(protectedUrl)
}

function parseImageDestination(
  slide: string,
  start: number
): { rawUrl: string; nextIndex: number } | null {
  if (slide[start] === '<') {
    for (let index = start + 1; index < slide.length; index += 1) {
      const ch = slide[index]
      if (ch === '\\' && index + 1 < slide.length) {
        index += 1
      } else if (ch === '<' || ch === '\n' || ch === '\r') {
        return null
      } else if (ch === '>') {
        const rawUrl = slide.slice(start + 1, index)
        return rawUrl.length > 0 ? { rawUrl, nextIndex: index + 1 } : null
      }
    }
    return null
  }

  const nativeWindows = NATIVE_WINDOWS_PATH.test(slide.slice(start, start + 4))
  let parenDepth = 0
  let index = start
  while (index < slide.length) {
    const code = slide.charCodeAt(index)
    if (code <= 0x20 || code === 0x7f) {
      break
    }
    const ch = slide[index]
    if (ch === '\\' && index + 1 < slide.length) {
      const routeGroup = nativeWindows && parenDepth === 0 && startsWindowsRouteGroup(slide, index)
      index += routeGroup ? 1 : 2
      continue
    }
    if (ch === '(') {
      parenDepth += 1
    } else if (ch === ')') {
      if (parenDepth === 0) {
        break
      }
      parenDepth -= 1
    }
    index += 1
  }
  return parenDepth === 0 && index > start
    ? { rawUrl: slide.slice(start, index), nextIndex: index }
    : null
}

function parseImageTitle(
  slide: string,
  start: number
): { title: string; nextIndex: number } | null {
  const opener = slide[start]
  const closer = opener === '"' ? '"' : opener === "'" ? "'" : opener === '(' ? ')' : null
  if (!closer) {
    return null
  }
  for (let index = start + 1; index < slide.length; index += 1) {
    const ch = slide[index]
    if (ch === '\\' && index + 1 < slide.length) {
      index += 1
    } else if (opener === '(' && ch === '(') {
      return null
    } else if (ch === closer) {
      return {
        title: unescapeMarkdownString(slide.slice(start + 1, index)),
        nextIndex: index + 1
      }
    }
  }
  return null
}

function isAllowedCarouselImageSrc(src: string): boolean {
  if (!src) {
    return false
  }
  for (let index = 0; index < src.length; index += 1) {
    const code = src.charCodeAt(index)
    if (code < 0x20 || code === 0x7f) {
      return false
    }
  }
  if (isWindowsAbsolutePathLike(src)) {
    return true
  }
  const colon = src.indexOf(':')
  if (colon === -1) {
    return true
  }
  const firstDelimiter = src.search(/[/?#]/)
  return (firstDelimiter !== -1 && colon > firstDelimiter) || SAFE_IMAGE_SCHEME_PATTERN.test(src)
}

function parseSingleImageSlide(rawSlide: string): MarkdownCarouselImage | null {
  const slide = rawSlide.trim()
  const parsedAlt = slide ? parseImageAlt(slide) : null
  if (!parsedAlt || slide[parsedAlt.nextIndex] !== '(') {
    return null
  }
  const parsedDest = parseImageDestination(
    slide,
    skipOptionalLineEndingSpace(slide, parsedAlt.nextIndex + 1)
  )
  if (!parsedDest) {
    return null
  }

  let cursor = skipOptionalLineEndingSpace(slide, parsedDest.nextIndex)
  let title: string | undefined
  if (cursor > parsedDest.nextIndex && slide[cursor] !== ')') {
    const parsedTitle = parseImageTitle(slide, cursor)
    if (!parsedTitle) {
      return null
    }
    title = parsedTitle.title
    cursor = skipOptionalLineEndingSpace(slide, parsedTitle.nextIndex)
  }
  if (slide[cursor] !== ')' || cursor + 1 !== slide.length) {
    return null
  }

  const src = unescapeImageDestination(parsedDest.rawUrl).trim()
  if (!isAllowedCarouselImageSrc(src)) {
    return null
  }
  return title !== undefined ? { src, alt: parsedAlt.alt, title } : { src, alt: parsedAlt.alt }
}

/** Parse an image-only `carousel` fence body; returns null for non-image or invalid blocks. */
export function parseMarkdownImageCarousel(
  source: string
): [MarkdownCarouselImage, ...MarkdownCarouselImage[]] | null {
  const images: MarkdownCarouselImage[] = []
  const tracker = createMarkdownFenceTracker()
  let slideStart = 0
  let valid = true

  const pushSlide = (end: number): void => {
    if (!valid) {
      return
    }
    const image = parseSingleImageSlide(source.slice(slideStart, end))
    if (!image) {
      valid = false
      return
    }
    images.push(image)
  }

  forEachMarkdownLine(source, (lineStart, lineEnd, nextLineStart) => {
    if (!valid) {
      return
    }
    if (
      !tracker.insideFence &&
      SLIDE_SEPARATOR_PATTERN.test(source.slice(lineStart, lineEnd).trim())
    ) {
      pushSlide(lineStart)
      slideStart = nextLineStart
      return
    }
    tracker.consumeRange(source, lineStart, lineEnd)
  })

  pushSlide(source.length)
  const [first, ...rest] = images
  return valid && first ? [first, ...rest] : null
}
