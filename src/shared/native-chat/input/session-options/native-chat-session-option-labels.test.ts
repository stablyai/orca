import { expect, it } from 'vitest'
import type { SessionOptionDescriptor } from '../native-chat-session-options'
import {
  nativeChatOptionValuesLabel,
  sayNativeChatSessionOptionEnglish as say
} from './native-chat-session-option-labels'

const effort: SessionOptionDescriptor = {
  id: 'effort',
  label: 'Effort',
  kind: {
    type: 'select',
    currentValue: 'medium',
    choices: [
      { value: 'low', label: 'Low' },
      { value: 'medium', label: 'Medium' }
    ]
  },
  valueSource: 'applied',
  transport: 'agent-session',
  settable: true
}
const fastMode: SessionOptionDescriptor = {
  id: 'fastMode',
  label: 'Fast mode',
  kind: { type: 'boolean', currentValue: true },
  valueSource: 'applied',
  transport: 'agent-session',
  settable: true
}

it('joins option values with the caller separator, keeping the dotted default for mobile', () => {
  expect(nativeChatOptionValuesLabel([effort, fastMode], say, ' ')).toBe('Med Fast')
  expect(nativeChatOptionValuesLabel([effort, fastMode], say)).toBe('Med · Fast')
  expect(nativeChatOptionValuesLabel([{ ...effort, valueSource: 'unknown' }], say, ' ')).toBe('')
})

// Unseparated, a CLI-default effort would read as part of the model name ("Gemini 3 Flash Default").
it('leaves a default effort out of the option values', () => {
  const defaultEffort: SessionOptionDescriptor = {
    ...effort,
    kind: {
      type: 'select',
      currentValue: 'default',
      choices: [{ value: 'default', label: 'Default' }]
    }
  }
  expect(nativeChatOptionValuesLabel([defaultEffort, fastMode], say, ' ')).toBe('Fast')
})
