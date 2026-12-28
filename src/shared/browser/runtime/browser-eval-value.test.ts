import { expect, it } from 'vitest'
import { browserEvalValue } from './browser-eval-value'

it('keeps JSON primitive and object result types from CDP', () => {
  expect(browserEvalValue({ value: false })).toBe(false)
  expect(browserEvalValue({ value: 42 })).toBe(42)
  expect(browserEvalValue({ value: null })).toBeNull()
  expect(browserEvalValue({ value: { nested: true } })).toEqual({ nested: true })
})

it('falls back to the CDP description when there is no returned value', () => {
  expect(browserEvalValue({ description: 'undefined' })).toBe('undefined')
  expect(browserEvalValue({})).toBe('')
})
