import { describe, expect, it } from 'vitest'
import { decodeWorkerJoinLink, encodeWorkerJoinLink } from './worker-join-link'

const LINK = {
  kind: 'pool' as const,
  coordinator: {
    addresses: ['10.1.2.3', 'fd00::5'],
    port: 6768,
    publicKeyB64: `${'B'.repeat(43)}=`
  },
  tokenId: 'abcDEF123_-x',
  secret: 'S'.repeat(43)
}

describe('worker join link', () => {
  it('round-trips and refuses anything that is not exactly a join link', () => {
    const text = encodeWorkerJoinLink(LINK)
    expect(text.startsWith('orca://join?code=')).toBe(true)
    expect(decodeWorkerJoinLink(`  ${text}\n`)).toEqual({ v: 1, ...LINK })

    const code = text.slice('orca://join?code='.length)
    for (const bad of [
      `orca://pair?code=${code}`,
      `orca://join/x?code=${code}`,
      `https://join?code=${code}`,
      'orca://join?code=',
      `orca://join?code=${code}%2B`,
      `orca://join?code=${Buffer.from(JSON.stringify({ v: 1, ...LINK, extra: 1 })).toString('base64url')}`,
      `orca://join?code=${Buffer.from(JSON.stringify({ v: 1, ...LINK, secret: 'short' })).toString('base64url')}`,
      `orca://join?code=${'A'.repeat(3000)}`
    ]) {
      expect(decodeWorkerJoinLink(bad)).toBeNull()
    }
  })
})
