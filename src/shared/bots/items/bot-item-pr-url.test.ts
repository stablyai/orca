import { expect, it } from 'vitest'
import { botItemPrRefOfUrl } from './bot-items'

it('maps GitHub www links to the same PR without matching other hosts', () => {
  expect(botItemPrRefOfUrl('https://www.github.com/org/api/pull/42/files#diff-123')).toBe(
    'org/api#42'
  )
  expect(botItemPrRefOfUrl('https://www.github.com.example.org/org/api/pull/42')).toBeNull()
})
