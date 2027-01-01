// An uploaded picture, cropped square from its center and scaled to Slack's 512 px. DOM only: the desktop's
// renderer and the phone's page draw it on a canvas.
import { BOT_AVATAR_SIZE, MIN_BOT_AVATAR_SOURCE_SIDE } from '../../bot-avatar'
import {
  CLIPBOARD_IMAGE_TOO_LARGE_ERROR,
  encodeClipboardImageWithinLimit
} from '../../clipboard/clipboard-image'

export const BOT_AVATAR_TOO_SMALL = 'bot_avatar_too_small'
export const BOT_AVATAR_TOO_BUSY = 'bot_avatar_too_busy'

/** The picture drawn on a new 512 px canvas; throws BOT_AVATAR_TOO_SMALL under 128 px on its short side. */
export function drawSquareBotAvatar(
  source: CanvasImageSource,
  width: number,
  height: number
): CanvasRenderingContext2D {
  const side = Math.min(width, height)
  if (side < MIN_BOT_AVATAR_SOURCE_SIDE) {
    throw new Error(BOT_AVATAR_TOO_SMALL)
  }
  const canvas = document.createElement('canvas')
  canvas.width = BOT_AVATAR_SIZE
  canvas.height = BOT_AVATAR_SIZE
  const context = canvas.getContext('2d')
  if (!context) {
    throw new Error('bot_avatar_invalid')
  }
  context.imageSmoothingQuality = 'high'
  context.drawImage(
    source,
    (width - side) / 2,
    (height - side) / 2,
    side,
    side,
    0,
    0,
    BOT_AVATAR_SIZE,
    BOT_AVATAR_SIZE
  )
  return context
}

type EncodePng = (canvas: HTMLCanvasElement) => string | Promise<string>

/** `square` drawn at `detail` px and back up to its own size, as base64 PNG. */
async function softenedBotAvatarPng(
  square: HTMLCanvasElement,
  detail: number,
  encode: EncodePng
): Promise<string> {
  if (detail >= square.width) {
    return encode(square)
  }
  const small = document.createElement('canvas')
  const canvas = document.createElement('canvas')
  try {
    small.width = detail
    small.height = detail
    small.getContext('2d')?.drawImage(square, 0, 0, detail, detail)
    canvas.width = square.width
    canvas.height = square.height
    const context = canvas.getContext('2d')
    if (context) {
      // Whole pixels repeat, which PNG packs small; a smoothed upscale stays as large as the photo.
      context.imageSmoothingEnabled = false
      context.drawImage(small, 0, 0, square.width, square.height)
    }
    return await encode(canvas)
  } finally {
    small.width = small.height = 0
    canvas.width = canvas.height = 0
  }
}

/** The 512 px `square` as base64 PNG within `maxBase64Chars`, softened only when its own PNG is larger.
 *  It stays 512 px, the least a host takes; throws BOT_AVATAR_TOO_BUSY when no detail fits. */
export async function fitBotAvatarPng(
  square: HTMLCanvasElement,
  encode: EncodePng,
  maxBase64Chars: number
): Promise<string> {
  try {
    return await encodeClipboardImageWithinLimit(
      { width: square.width, height: square.height },
      (size) => softenedBotAvatarPng(square, size.width, encode),
      (base64) => base64.length,
      maxBase64Chars
    )
  } catch (error) {
    throw error instanceof Error && error.message === CLIPBOARD_IMAGE_TOO_LARGE_ERROR
      ? new Error(BOT_AVATAR_TOO_BUSY)
      : error
  }
}
