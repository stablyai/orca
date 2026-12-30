import { describe, expect, it } from 'vitest'
import { botToolSignInPastedQuery } from './bot-tool-sign-in'

const attempt = {
  authorizationUrl: 'https://auth.example.test/authorize?state=made-up-state',
  redirectUri: 'http://127.0.0.1:41234/callback'
}
const localhost = { ...attempt, redirectUri: 'http://localhost:41234/callback' }
const QUERY = 'code=made-up-code&state=made-up-state'

describe('a pasted sign-in address', () => {
  it.each([
    [`http://127.0.0.1:41234/callback?${QUERY}`, attempt],
    [`127.0.0.1:41234/callback?${QUERY}`, attempt],
    [`  127.0.0.1:41234/callback?${QUERY} \n`, attempt],
    [`localhost:41234/callback?${QUERY}`, localhost]
  ])('takes %j', (pasted, signIn) => {
    expect(botToolSignInPastedQuery(pasted, signIn)).toBe(QUERY)
  })

  it.each([
    `evil.example:41234/callback?${QUERY}`,
    `localhost:41234/callback?${QUERY}`,
    `127.0.0.1:41235/callback?${QUERY}`,
    `127.0.0.1:412345/callback?${QUERY}`,
    `127.0.0.1:41234/other?${QUERY}`,
    `127.0.0.1:41234/callback?code=made-up-code&state=other`,
    `127.0.0.1:41234/callback?code=made-up-code`,
    `user@127.0.0.1:41234/callback?${QUERY}`,
    '127.0.0.1:41234:text',
    `127.0.0.1:41234@evil.example/callback?${QUERY}`,
    `127.0.0.1:41234/callback?${QUERY}#part`,
    `127.0.0.1:41234/callback?${QUERY}&code=again`,
    `//127.0.0.1:41234/callback?${QUERY}`,
    `https://127.0.0.1:41234/callback?${QUERY}`,
    `ftp://127.0.0.1:41234/callback?${QUERY}`,
    `orca://127.0.0.1:41234/callback?${QUERY}`,
    `javascript:127.0.0.1:41234/callback?${QUERY}`
  ])('refuses %j', (pasted) => {
    expect(botToolSignInPastedQuery(pasted, attempt)).toBeNull()
  })

  it('leaves the text as pasted when the return address has no host', () => {
    const custom = { ...attempt, redirectUri: 'com.example.app:/callback' }
    expect(botToolSignInPastedQuery(`/callback?${QUERY}`, custom)).toBeNull()
  })
})
