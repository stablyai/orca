import { describe, expect, it } from 'vitest'
import { EMPTY_HOTEL_SEATING, normalizeHotelSeating } from './hotel-seating-state'

describe('normalizeHotelSeating', () => {
  it('reads malformed stored seating as empty or drops only the bad entries', () => {
    expect(normalizeHotelSeating(undefined)).toEqual(EMPTY_HOTEL_SEATING)
    expect(normalizeHotelSeating('{not json')).toEqual(EMPTY_HOTEL_SEATING)
    expect(
      normalizeHotelSeating({
        zones: { orca: 0, bad: -1 },
        seats: { a: { zone: 'orca', slot: 2, seenAt: 5 }, b: { zone: 'orca', slot: 'x' } }
      })
    ).toEqual({ zones: { orca: 0 }, seats: { a: { zone: 'orca', slot: 2, seenAt: 5 } } })
  })
})
