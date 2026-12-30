import { describe, expect, it } from 'vitest'
import {
  BOT_CUSTOM_EMOJI_MAX_BYTES,
  BotCustomEmojiSchema,
  botCustomEmojiImageType,
  splitBotCustomEmoji
} from './bot-custom-emoji'

function png(width: number, height: number, length = 32): Uint8Array {
  const bytes = new Uint8Array(length)
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52])
  new DataView(bytes.buffer).setUint32(16, width)
  new DataView(bytes.buffer).setUint32(20, height)
  return bytes
}

/** A 16x16 GIF whose only frame, after one extension block, has the given size. */
function gif(width: number, height: number): Uint8Array {
  const size = (value: number) => [value & 0xff, value >> 8]
  const header = [...new TextEncoder().encode('GIF89a'), ...size(16), ...size(16), 0, 0, 0]
  const extension = [0x21, 0xf9, 4, 0, 0, 0, 0, 0]
  const frame = [0x2c, 0, 0, 0, 0, ...size(width), ...size(height), 0, 2, 1, 0, 0]
  return Uint8Array.from([...header, ...extension, ...frame, 0x3b])
}

const text = (value: string) => new TextEncoder().encode(value)

describe('bot custom emoji', () => {
  // Security boundary: these bytes come from a file and are drawn in the app window.
  it('takes a small raster picture by its content and refuses everything else', () => {
    expect(botCustomEmojiImageType(png(256, 256))).toBe('image/png')
    expect(botCustomEmojiImageType(png(257, 16))).toBeNull()
    expect(botCustomEmojiImageType(png(16, 60_000))).toBeNull()
    expect(botCustomEmojiImageType(png(16, 16, BOT_CUSTOM_EMOJI_MAX_BYTES + 1))).toBeNull()
    expect(botCustomEmojiImageType(gif(16, 16))).toBe('image/gif')
    expect(botCustomEmojiImageType(gif(600, 600))).toBeNull()
    expect(botCustomEmojiImageType(text('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull()
    expect(botCustomEmojiImageType(text('GIF89a'))).toBeNull()
    expect(botCustomEmojiImageType(text('<script>alert(1)</script>'))).toBeNull()
  })

  // Security boundary: the version is a file name in the bot's home.
  it('refuses a name or version that could be a path', () => {
    const version = '0123456789abcdef0123456789abcdef'
    expect(BotCustomEmojiSchema.safeParse({ name: 'in_review', version }).success).toBe(true)
    for (const bad of ['../bot.json', '..', 'a/b', 'a\\b', '']) {
      expect(BotCustomEmojiSchema.safeParse({ name: bad, version }).success).toBe(false)
      expect(BotCustomEmojiSchema.safeParse({ name: 'ok', version: bad }).success).toBe(false)
    }
  })

  it('finds known codes and keeps every other colon as text', () => {
    const ship = { name: 'ship', version: 'a' }
    const wait = { name: '30', version: 'b' }
    const split = (value: string) =>
      splitBotCustomEmoji(value, [ship, wait]).map((part) =>
        part.emoji ? [part.start, part.emoji.name] : part.text
      )
    expect(split(':ship: Release')).toEqual([[0, 'ship'], ' Release'])
    expect(split('배포:ship::gone::30:')).toEqual(['배포', [2, 'ship'], ':gone:', [14, '30']])
    for (const plain of [
      'at 10:30:45',
      'std::ship::x',
      'a:ship:',
      ':ship:x',
      '/:ship:',
      ':gone:'
    ]) {
      expect(split(plain)).toEqual([plain])
    }
    expect(splitBotCustomEmoji(':ship:', undefined)).toEqual([{ start: 0, text: ':ship:' }])
  })
})
