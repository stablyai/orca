import { expect, it } from 'vitest'
import { askSingleSelectAdvancesLocally } from './native-chat-ask-card-rules'

// A non-last single choice must not be classified as a send. Doing so would restore the
// stray-tap submit fixed by #51740. #91085.

const choice = {
  questionCount: 3,
  index: 1,
  multiSelect: false,
  showsPreviews: false,
  optionIndex: 0,
  otherIndex: -1,
  alreadyChosen: false
}

it('steps locally for a normal single choice that is not the last question', () => {
  expect(askSingleSelectAdvancesLocally(choice)).toBe(true)
})

it('does not advance the last question, a single question, multi-select, Other, or a preview', () => {
  expect(askSingleSelectAdvancesLocally({ ...choice, index: 2 })).toBe(false)
  expect(askSingleSelectAdvancesLocally({ ...choice, questionCount: 1, index: 0 })).toBe(false)
  expect(askSingleSelectAdvancesLocally({ ...choice, multiSelect: true })).toBe(false)
  expect(askSingleSelectAdvancesLocally({ ...choice, optionIndex: -1 })).toBe(false)
  expect(askSingleSelectAdvancesLocally({ ...choice, showsPreviews: true })).toBe(false)
  expect(askSingleSelectAdvancesLocally({ ...choice, alreadyChosen: true })).toBe(false)
})
