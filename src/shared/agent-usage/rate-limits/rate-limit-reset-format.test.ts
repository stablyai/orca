import { describe, expect, it } from 'vitest'
import { validResetAt } from './rate-limit-reset-format'

// ECMAScript Dates span ±8.64e15 ms; anything outside cannot be formatted.
const MAX_DATE_MS = 8.64e15

describe('validResetAt', () => {
  it.each([null, undefined, Number.NaN, Infinity, -Infinity, MAX_DATE_MS + 1, -MAX_DATE_MS - 1])(
    'treats %s as an unknown reset',
    (resetsAt) => {
      expect(validResetAt(resetsAt)).toBeNull()
    }
  )

  it.each([0, -1, 1_765_000_000_000, MAX_DATE_MS, -MAX_DATE_MS])(
    'keeps the representable time %s',
    (resetsAt) => {
      expect(validResetAt(resetsAt)).toBe(resetsAt)
    }
  )
})
