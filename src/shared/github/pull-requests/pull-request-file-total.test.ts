import { expect, it } from 'vitest'
import { pullRequestFileTotal } from './pull-request-file-total'

it('takes the pull request count only when the listing is full', () => {
  expect(pullRequestFileTotal(300, 400)).toBe(400)
  expect(pullRequestFileTotal(300, undefined)).toBe(300)
  expect(pullRequestFileTotal(5, 6)).toBe(5)
})
