import { describe, expect, it } from 'vitest'
import { parseWebSearchCitationMarker } from './codex-file-citation'

describe('parseWebSearchCitationMarker', () => {
  it('matches a single web-search citation marker', () => {
    const marker = '\uE200cite\uE202turn3search0\uE201'
    expect(parseWebSearchCitationMarker(`answer ${marker} done`, 7)).toBe(7 + marker.length)
  })

  it('matches a marker citing several results', () => {
    const marker = '\uE200cite\uE202turn3search0\uE202turn3search1\uE201'
    expect(parseWebSearchCitationMarker(marker)).toBe(marker.length)
  })

  it('rejects malformed or unrelated private-use text', () => {
    expect(parseWebSearchCitationMarker('\uE200cite\uE201')).toBeNull()
    expect(parseWebSearchCitationMarker('\uE200file\uE202turn3search0\uE201')).toBeNull()
    expect(parseWebSearchCitationMarker('cite\uE202turn3search0\uE201')).toBeNull()
  })
})
