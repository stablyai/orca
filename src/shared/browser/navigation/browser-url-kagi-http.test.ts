import { expect, it } from 'vitest'
import { redactKagiSessionToken } from './browser-url'

it('redacts Kagi tokens before the browser upgrades an http URL', () => {
  expect(redactKagiSessionToken('http://kagi.com/search?token=secret')).toBe(
    'http://kagi.com/search'
  )
  expect(redactKagiSessionToken('https://kagi.com/search?token=secret')).toBe(
    'https://kagi.com/search'
  )
})
