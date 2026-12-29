import { expect, it } from 'vitest'
import { redactKagiSessionToken } from './browser-url'

it('redacts a Kagi token when the hostname uses a trailing root dot', () => {
  for (const url of ['https://kagi.com.?token=secret', 'https://www.kagi.com.?token=secret']) {
    expect(redactKagiSessionToken(url)).not.toContain('secret')
  }
})
