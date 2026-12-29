import { expect, it } from 'vitest'
import { makeTestBotItem } from './bot-item.test-fixture'
import { needsYouFollowStatus, nextItemAfterAcceptedAnswer } from './bot-item-walk'

// Jumping after a refused answer, or past an item that still needs one, loses the user's place
// and can skip work. #91085.

const row = (uid: string, status: 'needs_you' | 'other' | 'unknown') => ({ uid, status })

it('stays put when the send was not accepted', () => {
  expect(
    nextItemAfterAcceptedAnswer(false, [row('next', 'needs_you'), row('later', 'needs_you')])
  ).toBeNull()
})

it('opens the next item that needs an answer and does not skip one', () => {
  expect(
    nextItemAfterAcceptedAnswer(true, [
      row('done', 'other'),
      row('still', 'needs_you'),
      row('after', 'needs_you')
    ])
  ).toBe('still')
})

it('does not skip a row whose status is not loaded', () => {
  expect(
    nextItemAfterAcceptedAnswer(true, [row('unloaded', 'unknown'), row('later', 'needs_you')])
  ).toBe('unloaded')
})

it('stays put when every following row is known not to need an answer', () => {
  expect(nextItemAfterAcceptedAnswer(true, [row('done', 'other')])).toBeNull()
  expect(nextItemAfterAcceptedAnswer(true, [])).toBeNull()
})

it('does not treat a snoozed item as needing an answer now', () => {
  const snoozed = makeTestBotItem(2, { status: 'needs_you', snoozedUntil: 5_000 })
  const asking = makeTestBotItem(3, { status: 'needs_you' })
  expect(needsYouFollowStatus(undefined, null, 1_000)).toBe('unknown')
  expect(needsYouFollowStatus(snoozed, null, 1_000)).toBe('other')
  expect(needsYouFollowStatus(asking, null, 1_000)).toBe('needs_you')
})
