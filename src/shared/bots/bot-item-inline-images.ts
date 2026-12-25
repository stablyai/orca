// Resolves Markdown image references inside a Bot Item comment strictly against that comment's own
// committed (or pending staged) image attachments, skipping code blocks and inline code spans.
import { isCommittedAgentSessionAttachmentPath } from '../agent-session/agent-session-attachments'
import { classifyRemoteChatImageUrl } from '../native-chat/media/remote-chat-image-url'
import { decodeHtmlEntities } from '../text/html-entities'
import { forEachMarkdownImageDestination } from './bot-item-inline-image-scan'
import type { BotItemCommentImage } from './items/bot-items'

const SCHEME_PREFIX = /^[A-Za-z][A-Za-z0-9+.-]*:/
const ASCII_PUNCTUATION_ESCAPE = /\\([!"#$%&'()*+,-./:;<=>?@[\\\]^_`{|}~])/g

function unescapeMarkdownDestination(value: string): string {
  return value.replace(ASCII_PUNCTUATION_ESCAPE, '$1')
}

export type BotItemInlineImageMatchResult = {
  /** Committed/staged attachment paths referenced inline in non-code Markdown image syntax. */
  referencedPaths: ReadonlySet<string>
  /** Unique matched attachments in first-appearance order in the Markdown body. */
  referencedImages: BotItemCommentImage[]
  /** Original comment attachments that were not matched inline and remain in the bottom strip. */
  unreferencedImages: BotItemCommentImage[]
  /** Reading-order gallery list across inline-referenced attachments followed by unreferenced ones. */
  galleryImages: BotItemCommentImage[]
  hasInlineImages: boolean
  /** True when the body contains an image destination the renderer loads from a remote URL. */
  hasRemoteImages: boolean
}

function pathBasename(filePath: string): string {
  const parts = filePath.split(/[\\/]/)
  return parts.at(-1) ?? ''
}

function safeDecodeURIComponent(value: string): string | null {
  try {
    return decodeURIComponent(value)
  } catch {
    return null
  }
}

/** True for a flat attachment filename: no directories, traversal or NUL bytes. */
function isFlatFilename(name: string): boolean {
  return (
    Boolean(name) &&
    name !== '.' &&
    name !== '..' &&
    !name.includes('/') &&
    !name.includes('\\') &&
    !name.includes('\0')
  )
}

/**
 * Destination spellings that identify one attachment, in a precedence independent of whether the
 * parser hands back the authored form (`a b.png`) or the encoded URL (`a%20b.png`). The decoded
 * filename is the identity; the raw spelling keeps literal percent sequences such as `100%20done.png`
 * matching, and the encoded spelling covers destinations authored with literal spaces.
 */
function attachmentFilenameCandidates(rawSrc: string): string[] {
  let target = rawSrc.trim()
  if (target.startsWith('<') && target.endsWith('>')) {
    target = target.slice(1, -1).trim()
  }
  if (!target || SCHEME_PREFIX.test(target) || target.startsWith('/') || target.startsWith('\\')) {
    return []
  }
  while (target.startsWith('./')) {
    target = target.slice(2)
  }
  if (!target) {
    return []
  }
  const queryOrHash = target.search(/[?#]/)
  const variants = queryOrHash > 0 ? [target, target.slice(0, queryOrHash)] : [target]
  const candidates: string[] = []
  const push = (name: string): void => {
    if (isFlatFilename(name) && !candidates.includes(name)) {
      candidates.push(name)
    }
  }
  for (const variant of variants) {
    const unescaped = unescapeMarkdownDestination(variant)
    const decoded =
      safeDecodeURIComponent(decodeHtmlEntities(unescaped)) ?? decodeHtmlEntities(unescaped)
    if (isFlatFilename(decoded)) {
      push(decoded)
      push(variant)
      const encoded = encodeURIComponent(decoded)
      if (encoded !== decoded) {
        push(encoded)
      }
    } else {
      // Preserve the legacy raw candidate for percent-encoded separators, but never synthesize one.
      push(variant)
    }
  }
  return candidates
}

/** True only for committed host attachment store files or explicitly staged pending uploads. */
export function isBotItemInlineEligibleImage(
  image: BotItemCommentImage,
  stagedPaths?: ReadonlySet<string>
): boolean {
  return (
    isCommittedAgentSessionAttachmentPath(image.path) ||
    Boolean(stagedPaths && stagedPaths.has(image.path))
  )
}

/** Match a single Markdown image destination strictly against this comment's eligible attachments. */
export function matchBotItemCommentImage(
  rawSrc: string | undefined,
  images: readonly BotItemCommentImage[],
  stagedPaths?: ReadonlySet<string>
): BotItemCommentImage | null {
  if (!rawSrc || images.length === 0) {
    return null
  }
  const candidates = attachmentFilenameCandidates(rawSrc)
  if (candidates.length === 0) {
    return null
  }
  const eligible = images.filter((image) => isBotItemInlineEligibleImage(image, stagedPaths))
  if (eligible.length === 0) {
    return null
  }
  for (const candidate of candidates) {
    const byName = eligible.find((image) => image.name === candidate)
    if (byName) {
      return byName
    }
    const byBasename = eligible.find((image) => pathBasename(image.path) === candidate)
    if (byBasename) {
      return byBasename
    }
  }
  return null
}

function emptyMatchResult(images: readonly BotItemCommentImage[]): BotItemInlineImageMatchResult {
  return {
    referencedPaths: new Set(),
    referencedImages: [],
    unreferencedImages: [...images],
    galleryImages: [...images],
    hasInlineImages: false,
    hasRemoteImages: false
  }
}

/** Scan a comment's Markdown body to identify inline-referenced attachments and bottom-strip fallbacks. */
export function collectBotItemInlineImageMatches(
  markdown: string,
  images: readonly BotItemCommentImage[],
  stagedPaths?: ReadonlySet<string>
): BotItemInlineImageMatchResult {
  if (!markdown || !markdown.includes('![')) {
    return emptyMatchResult(images)
  }
  const eligible = images.filter((image) => isBotItemInlineEligibleImage(image, stagedPaths))

  const referencedPaths = new Set<string>()
  const referencedImages: BotItemCommentImage[] = []
  let hasRemoteImages = false

  forEachMarkdownImageDestination(markdown, (destination) => {
    if (classifyRemoteChatImageUrl(destination)) {
      hasRemoteImages = true
    }
    const matched = matchBotItemCommentImage(destination, eligible, stagedPaths)
    if (matched && !referencedPaths.has(matched.path)) {
      referencedPaths.add(matched.path)
      referencedImages.push(matched)
    }
  })

  const unreferencedImages = images.filter((image) => !referencedPaths.has(image.path))
  return {
    referencedPaths,
    referencedImages,
    unreferencedImages,
    galleryImages: [...referencedImages, ...unreferencedImages],
    hasInlineImages: referencedImages.length > 0,
    hasRemoteImages
  }
}
