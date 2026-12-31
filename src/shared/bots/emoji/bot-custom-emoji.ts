// A bot's custom emoji: small pictures its owner names, shown for `:name:` in the bot's item titles.
import { z } from 'zod'
import { detectImageFileSignature } from '../../file-content/image-file-signature'
import { readRasterImageDimensions } from '../../file-preview/raster-image-dimensions'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const BOT_CUSTOM_EMOJI_MAX_COUNT = 50
export const BOT_CUSTOM_EMOJI_MAX_BYTES = 128 * 1024
export const BOT_CUSTOM_EMOJI_MAX_SIDE = 256

/** The name alone, without its colons. */
export const BotCustomEmojiNameSchema = lazyZodSchema(() =>
  z.string().regex(/^[a-z0-9][a-z0-9_-]{0,31}$/)
)
/** A hash of the picture's bytes. It names the file, so no name a person types ever joins a path. */
export const BotCustomEmojiVersionSchema = lazyZodSchema(() => z.string().regex(/^[0-9a-f]{32}$/))

export const BotCustomEmojiSchema = lazyZodSchema(() =>
  z.object({ name: BotCustomEmojiNameSchema, version: BotCustomEmojiVersionSchema })
)
export type BotCustomEmoji = z.infer<typeof BotCustomEmojiSchema>

/** Whether every GIF frame stays inside the limit: browsers grow the picture to a first frame larger than its header says. */
function gifFramesFit(bytes: Uint8Array): boolean {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const colorTable = (flags: number) => (flags & 0x80 ? 3 * 2 ** ((flags & 7) + 1) : 0)
  let at = 13 + colorTable(bytes[10])
  while (at < bytes.length && bytes[at] !== 0x3b) {
    if (bytes[at] === 0x2c && at + 10 < bytes.length) {
      const right = view.getUint16(at + 1, true) + view.getUint16(at + 5, true)
      const bottom = view.getUint16(at + 3, true) + view.getUint16(at + 7, true)
      if (Math.max(right, bottom) > BOT_CUSTOM_EMOJI_MAX_SIDE) {
        return false
      }
      at += 11 + colorTable(bytes[at + 9])
    } else if (bytes[at] === 0x21) {
      at += 2
    } else {
      return false
    }
    while (bytes[at]) {
      at += bytes[at] + 1
    }
    at += 1
  }
  return true
}

/** The type to draw the bytes as, by their content; null when they are not a small enough picture. SVG is never one. */
export function botCustomEmojiImageType(bytes: Uint8Array): string | null {
  if (bytes.byteLength > BOT_CUSTOM_EMOJI_MAX_BYTES) {
    return null
  }
  const type = detectImageFileSignature(bytes)?.mimeType
  const size = type ? readRasterImageDimensions(bytes) : null
  if (!type || !size || Math.max(size.width, size.height) > BOT_CUSTOM_EMOJI_MAX_SIDE) {
    return null
  }
  return type === 'image/gif' && !gifFramesFit(bytes) ? null : type
}

export type BotEmojiTextPart = { start: number; text: string; emoji?: BotCustomEmoji }

// Codes may touch each other, but not a word, path or number: `std::urgent::x` and `10:30:45` stay text.
const SHORTCODES =
  /(?<![\p{Script=Latin}\p{N}_/\\:])(?::[a-z0-9][a-z0-9_-]{0,31}:)+(?![\p{Script=Latin}\p{N}_/\\:])/gu

/** Text split at the `:name:` codes of `emoji`; any other code stays in the text around it. */
export function splitBotCustomEmoji(
  text: string,
  emoji: readonly BotCustomEmoji[] | undefined
): BotEmojiTextPart[] {
  const parts: BotEmojiTextPart[] = []
  let at = 0
  if (emoji?.length && text.includes(':')) {
    for (const run of text.matchAll(SHORTCODES)) {
      for (const code of run[0].matchAll(/:([^:]+):/g)) {
        const known = emoji.find((entry) => entry.name === code[1])
        const start = run.index + code.index
        if (known) {
          if (start > at) {
            parts.push({ start: at, text: text.slice(at, start) })
          }
          parts.push({ start, text: code[0], emoji: known })
          at = start + code[0].length
        }
      }
    }
  }
  if (at < text.length) {
    parts.push({ start: at, text: text.slice(at) })
  }
  return parts
}
