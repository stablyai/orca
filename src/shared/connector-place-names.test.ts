import { describe, expect, it } from 'vitest'
import { legacyPlaceOf } from './connector-place-names'

describe('legacyPlaceOf', () => {
  it('reads Slack channel ids and links, not channel names that start with c, g or d', () => {
    const places = [
      'C0123ABCD',
      'CABCDEFGH',
      'c0123abcd',
      'https://acme.slack.com/archives/C0123ABCD',
      'https://notslack.com/archives/C0123ABCD',
      'general',
      'dev',
      'customers'
    ]
    expect(places.map((place) => legacyPlaceOf('slack', place))).toEqual([
      'C0123ABCD',
      'CABCDEFGH',
      'C0123ABCD',
      'C0123ABCD',
      null,
      null,
      null,
      null
    ])
  })
})
