import { expect, it } from 'vitest'
import { parseSocks5Credentials } from './socks5-tunnel'

it('limits each decoded SOCKS5 credential to 255 UTF-8 bytes', () => {
  const proxy = new URL('socks5://proxy.example')
  const limit = `${'é'.repeat(127)}a`
  proxy.username = limit
  proxy.password = limit
  expect(parseSocks5Credentials(proxy)).toEqual({ userId: limit, password: limit })
  for (const field of ['username', 'password'] as const) {
    const over = new URL(proxy)
    over[field] = `${limit}b`
    expect(parseSocks5Credentials(over)).toBeNull()
  }
})
