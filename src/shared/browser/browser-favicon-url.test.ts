import { describe, expect, it } from 'vitest'
import {
  MAX_REMOTE_TAB_FAVICON_URL_LENGTH,
  validatedGuestFaviconDataUrl
} from './browser-favicon-url'
const PNG_33_WIDE =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACEAAAAQCAYAAACYwhZnAAAAJUlEQVR4nGNQcEj4P9CYYaAdMOqIUUeMOmLUEaOOGHXEqCMowQDjQ5oe2gH4twAAAABJRU5ErkJggg=='
const GIF_AS_PNG = 'data:image/png;base64,R0lGODlhEAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAA'

describe('validatedGuestFaviconDataUrl', () => {
  it('rejects anything that is not a ≤32px PNG within the limit', () => {
    expect(validatedGuestFaviconDataUrl(PNG_33_WIDE)).toBeNull()
    expect(validatedGuestFaviconDataUrl(GIF_AS_PNG)).toBeNull()
    expect(validatedGuestFaviconDataUrl('data:image/png;base64,not!base64')).toBeNull()
    expect(validatedGuestFaviconDataUrl('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=')).toBeNull()
    expect(validatedGuestFaviconDataUrl('https://example.com/icon.png')).toBeNull()
    const oversized = `data:image/png;base64,${'A'.repeat(MAX_REMOTE_TAB_FAVICON_URL_LENGTH)}`
    expect(validatedGuestFaviconDataUrl(oversized)).toBeNull()
    expect(validatedGuestFaviconDataUrl(null)).toBeNull()
    expect(validatedGuestFaviconDataUrl(undefined)).toBeNull()
    expect(validatedGuestFaviconDataUrl(42)).toBeNull()
    expect(validatedGuestFaviconDataUrl({})).toBeNull()
  })
})
