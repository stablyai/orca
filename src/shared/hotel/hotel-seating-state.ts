// The Hotel's remembered desks, persisted in this device's UI state so every window and every Hotel tab
// seats a resident at the same desk, and reopening or restarting reproduces it.
import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export type HotelSeat = { zone: string; slot: number; seenAt: number }

export type HotelSeatingState = {
  /** Project desk areas by position; a project keeps its position. */
  zones: Record<string, number>
  seats: Record<string, HotelSeat>
}

export const EMPTY_HOTEL_SEATING: HotelSeatingState = { zones: {}, seats: {} }

const SeatIndex = lazyZodSchema(() => z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER))
const StoredSeat = lazyZodSchema(() =>
  z.object({ zone: z.string(), slot: SeatIndex, seenAt: z.number().finite() })
)
/** The exact shape a client may set; stored copies are read more forgivingly by normalizeHotelSeating. */
export const HotelSeatingParam = lazyZodSchema(() =>
  z.object({ zones: z.record(z.string(), SeatIndex), seats: z.record(z.string(), StoredSeat) })
)
const StoredSeating = lazyZodSchema(() =>
  z.object({
    zones: z.record(z.string(), z.unknown()).optional(),
    seats: z.record(z.string(), z.unknown()).optional()
  })
)

/** Read stored seating, dropping anything malformed instead of losing the whole office. */
export function normalizeHotelSeating(value: unknown): HotelSeatingState {
  const stored = StoredSeating.safeParse(value)
  if (!stored.success) {
    return EMPTY_HOTEL_SEATING
  }
  // Each entry is checked alone, so one bad entry costs only itself.
  const zones: Record<string, number> = {}
  for (const [zone, index] of Object.entries(stored.data.zones ?? {})) {
    const parsed = SeatIndex.safeParse(index)
    if (parsed.success) {
      zones[zone] = parsed.data
    }
  }
  const seats: Record<string, HotelSeat> = {}
  for (const [key, seat] of Object.entries(stored.data.seats ?? {})) {
    const parsed = StoredSeat.safeParse(seat)
    if (parsed.success) {
      seats[key] = parsed.data
    }
  }
  return { zones, seats }
}
