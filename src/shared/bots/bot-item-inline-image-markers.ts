// Bot Item comments store pasted images as `[Image #N]` markers plus an ordered `images` array.
// The marker parser on main already protects code spans/fences and quoted file references; this
// module turns the in-range markers into Markdown images whose destination carries the 1-based
// index, so the existing desktop/mobile image pipelines place them without filename matching.
import { sentImagePromptMarkers } from '../native-chat/transcript/images/native-chat-sent-image-prompt-markers'
import type { BotItemCommentImage } from './items/bot-items'

// Slash keeps the token a non-flat filename for the existing destination matcher, while the
// `orca-bot-item-image-marker/` prefix reserves the namespace for marker rewrites.
const MARKER_DESTINATION_PREFIX = 'orca-bot-item-image-marker/'
const MARKER_DESTINATION_PATTERN = /^orca-bot-item-image-marker\/(\d+)$/

function botItemImageMarkerDestination(number: number): string {
  return `${MARKER_DESTINATION_PREFIX}${number}`
}

export function parseBotItemImageMarkerDestination(src: string | undefined | null): number | null {
  const match = MARKER_DESTINATION_PATTERN.exec((src ?? '').trim())
  return match ? Number(match[1]) : null
}

type BotItemImageMarkerPlacement = {
  number: number
  image: BotItemCommentImage
}

type PreparedBotItemCommentText = {
  text: string
  /** Valid, in-range marker occurrences in source order; dangling markers stay literal in `text`. */
  markers: BotItemImageMarkerPlacement[]
}

/**
 * Rewrite every in-range `[Image #N]` outside code spans/fences into an indexed Markdown image.
 * Out-of-range (dangling) markers and markers inside protected code/file quotes are left as authored.
 * The replacement alt has no square brackets, so preparing an already prepared text is a no-op.
 */
export function prepareBotItemCommentText(
  text: string,
  images: readonly BotItemCommentImage[]
): PreparedBotItemCommentText {
  const found = sentImagePromptMarkers(text)
  if (found.length === 0) {
    return { text, markers: [] }
  }
  const markers: BotItemImageMarkerPlacement[] = []
  let output = ''
  let last = 0
  for (const marker of found) {
    const image = images[marker.number - 1]
    if (!image) {
      continue
    }
    output += text.slice(last, marker.start)
    output += `![Image #${marker.number}](${botItemImageMarkerDestination(marker.number)})`
    last = marker.end
    markers.push({ number: marker.number, image })
  }
  output += text.slice(last)
  return { text: output, markers }
}
