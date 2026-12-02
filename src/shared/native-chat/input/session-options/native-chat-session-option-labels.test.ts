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
