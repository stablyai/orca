// Collects the inline-image placement of a Bot Item comment: the shared Markdown scanner feeds the
// strict attachment matcher, and the result drives the bottom-strip and gallery ordering.
import { classifyRemoteChatImageUrl } from '../native-chat/media/remote-chat-image-url'
import {
  forEachMarkdownImageDestination,
  mayContainMarkdownImage
} from './bot-item-inline-image-scan'
import {
  parseBotItemImageMarkerDestination,
  prepareBotItemCommentText
} from './bot-item-inline-image-markers'
import {
  isBotItemInlineEligibleImage,
  matchBotItemCommentImage
} from './bot-item-inline-image-match'
import type { BotItemCommentImage } from './items/bot-items'

export {
  isBotItemInlineEligibleImage,
  matchBotItemCommentImage
} from './bot-item-inline-image-match'
export {
  parseBotItemImageMarkerDestination,
  prepareBotItemCommentText
} from './bot-item-inline-image-markers'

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
  // Valid `[Image #N]` markers become indexed image destinations first so they share the Markdown
  // scan's document order, code protection and renderer checks.
  const prepared = prepareBotItemCommentText(markdown, images)
  if (!mayContainMarkdownImage(prepared.text)) {
    return emptyMatchResult(images)
  }
  const eligible = images.filter((image) => isBotItemInlineEligibleImage(image, stagedPaths))

  const referencedPaths = new Set<string>()
  const referencedImages: BotItemCommentImage[] = []
  let hasRemoteImages = false

  forEachMarkdownImageDestination(prepared.text, (destination) => {
    const markerNumber = parseBotItemImageMarkerDestination(destination)
    if (markerNumber !== null) {
      const markerImage = images[markerNumber - 1]
      if (
        markerImage &&
        isBotItemInlineEligibleImage(markerImage, stagedPaths) &&
        !referencedPaths.has(markerImage.path)
      ) {
        referencedPaths.add(markerImage.path)
        referencedImages.push(markerImage)
      }
      return
    }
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
