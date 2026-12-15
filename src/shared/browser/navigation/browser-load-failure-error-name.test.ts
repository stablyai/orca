import { describe, expect, it } from 'vitest'
import { describeBrowserLoadFailure } from './browser-load-failure'

describe('describeBrowserLoadFailure errorName', () => {
  it('keeps digits in Chromium net error names', () => {
    const errorName = (code: number, description: string): string | null =>
      describeBrowserLoadFailure({ code, description, validatedUrl: 'https://example.com/' }, null)
        .errorName

    expect(errorName(-337, 'ERR_HTTP2_PROTOCOL_ERROR')).toBe('ERR_HTTP2_PROTOCOL_ERROR')
    expect(errorName(-365, 'net::ERR_HTTP_1_1_REQUIRED')).toBe('ERR_HTTP_1_1_REQUIRED')
  })
})
