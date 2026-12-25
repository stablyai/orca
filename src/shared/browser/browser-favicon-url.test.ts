import { describe, expect, it } from 'vitest'
import {
  clientTabFavicon,
  MAX_REMOTE_TAB_FAVICON_URL_LENGTH,
  validatedGuestFaviconDataUrl
} from './browser-favicon-url'

const PNG_16 =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAGUlEQVR4nGNQcEj4TwlmGDVg1IBRA4aLAQDSpr8QjSLELAAAAABJRU5ErkJggg=='
const PNG_32 =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAMElEQVR4nO3OIQEAAAgDMKIQhSj0LwExbibmVz17SSUgICAgICAgICAgICAgIJAOPKKj/FvygFBLAAAAAElFTkSuQmCC'
const PNG_33_WIDE =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACEAAAAQCAYAAACYwhZnAAAAJUlEQVR4nGNQcEj4P9CYYaAdMOqIUUeMOmLUEaOOGHXEqCMowQDjQ5oe2gH4twAAAABJRU5ErkJggg=='
const GIF_AS_PNG = 'data:image/png;base64,R0lGODlhEAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAA'

describe('clientTabFavicon', () => {
  it('asks the guest to read a dropped same-origin loopback icon', () => {
    expect(
      clientTabFavicon(['http://127.0.0.1:3773/favicon.ico'], 'http://127.0.0.1:3773/app')
    ).toEqual({ guestReadUrl: 'http://127.0.0.1:3773/favicon.ico' })
    expect(clientTabFavicon(['http://localhost:3773/icon.svg'], 'http://localhost:3773/')).toEqual({
      guestReadUrl: 'http://localhost:3773/icon.svg'
    })
  })

  it('never guest-reads a cross-origin or non-web icon', () => {
    expect(
      clientTabFavicon(['http://127.0.0.1:3773/favicon.ico'], 'https://example.com/')
    ).toBeNull()
    expect(
      clientTabFavicon(['http://127.0.0.1:9999/favicon.ico'], 'http://127.0.0.1:3773/')
    ).toBeNull()
    expect(clientTabFavicon(['data:,'], 'http://127.0.0.1:3773/')).toBeNull()
    expect(clientTabFavicon(undefined, 'http://127.0.0.1:3773/')).toBeNull()
    expect(clientTabFavicon(['http://127.0.0.1:3773/favicon.ico'], null)).toBeNull()
    const overLong = `http://127.0.0.1:3773/icon.png?${'a'.repeat(2048)}`
    expect(clientTabFavicon([overLong], 'http://127.0.0.1:3773/')).toBeNull()
  })

  it('asks the guest to shrink an inline icon over the tab limit', () => {
    const badge = `data:image/png;base64,${'A'.repeat(2408)}`
    expect(clientTabFavicon([badge], 'http://127.0.0.1:3773/')).toEqual({ guestReadUrl: badge })
    const huge = `data:image/png;base64,${'A'.repeat(64 * 1024)}`
    expect(clientTabFavicon([huge], 'http://127.0.0.1:3773/')).toBeNull()
  })

  it('leaves an extension page with a long inline icon to the extension icon', () => {
    const inline = `data:image/png;base64,${'A'.repeat(2408)}`
    expect(clientTabFavicon([inline], 'chrome-extension://abc/options.html')).toBeNull()
  })

  it('prefers a directly loadable icon over a guest read', () => {
    expect(
      clientTabFavicon(
        ['http://127.0.0.1:3773/favicon.ico', 'https://cdn.example.com/icon.png'],
        'http://127.0.0.1:3773/'
      )
    ).toEqual({ url: 'https://cdn.example.com/icon.png' })
    expect(clientTabFavicon([PNG_16], 'http://127.0.0.1:3773/')).toEqual({ url: PNG_16 })
  })
})

describe('validatedGuestFaviconDataUrl', () => {
  it('accepts a small PNG data URL within the tab limit', () => {
    expect(validatedGuestFaviconDataUrl(PNG_16)).toBe(PNG_16)
    expect(validatedGuestFaviconDataUrl(PNG_32)).toBe(PNG_32)
  })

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
