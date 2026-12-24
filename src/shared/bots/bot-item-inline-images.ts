// Resolves Markdown image references inside a Bot Item comment strictly against that comment's own
// committed (or pending staged) image attachments, skipping code blocks and inline code spans.
import { isCommittedAgentSessionAttachmentPath } from '../agent-session/agent-session-attachments'
import { forEachMarkdownImageDestination } from './bot-item-inline-image-scan'
import type { BotItemCommentImage } from './items/bot-items'

const SCHEME_PREFIX = /^[A-Za-z][A-Za-z0-9+.-]*:/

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
  const variants = [target]
  const queryOrHash = target.search(/[?#]/)
  if (queryOrHash > 0) {
    variants.push(target.slice(0, queryOrHash))
  }
  const candidates: string[] = []
  const pushSafe = (name: string): void => {
    if (
      !name ||
      name === '.' ||
      name === '..' ||
      name.includes('/') ||
      name.includes('\\') ||
      name.includes('\0')
    ) {
      return
    }
    if (!candidates.includes(name)) {
      candidates.push(name)
    }
  }
  for (const variant of variants) {
    pushSafe(variant)
    if (variant.includes('%')) {
      const decoded = safeDecodeURIComponent(variant)
      if (decoded !== null) {
        pushSafe(decoded)
      }
    }
  }
  return candidates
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

/** Scan a comment's Markdown body to identify inline-referenced attachments and bottom-strip fallbacks. */
export function collectBotItemInlineImageMatches(
  markdown: string,
  images: readonly BotItemCommentImage[],
  stagedPaths?: ReadonlySet<string>
): BotItemInlineImageMatchResult {
  if (images.length === 0) {
    return {
      referencedPaths: new Set(),
      referencedImages: [],
      unreferencedImages: [],
      galleryImages: [],
      hasInlineImages: false
    }
  }
  const eligible = images.filter((image) => isBotItemInlineEligibleImage(image, stagedPaths))
  if (!markdown || !markdown.includes('![') || eligible.length === 0) {
    return {
      referencedPaths: new Set(),
      referencedImages: [],
      unreferencedImages: [...images],
      galleryImages: [...images],
      hasInlineImages: false
    }
  }

  const referencedPaths = new Set<string>()
  const referencedImages: BotItemCommentImage[] = []

  forEachMarkdownImageDestination(markdown, (destination) => {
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
    hasInlineImages: referencedImages.length > 0
  }
}
