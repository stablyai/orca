import { expect, it } from 'vitest'
import { isUnsupportedBotHandleUpdate } from './bot-handle-compatibility'

it('recognizes only the strict host refusal for the handle field', () => {
  const refusal = (code: string, message: string) => Object.assign(new Error(message), { code })
  expect(
    isUnsupportedBotHandleUpdate(refusal('invalid_argument', 'Unrecognized key: "handle"'))
  ).toBe(true)
  for (const error of [
    refusal('runtime_error', 'Unrecognized key: "handle"'),
    refusal('invalid_argument', 'Unrecognized key: "name"'),
    refusal('invalid_argument', 'Unrecognized keys: "handle", "name"'),
    refusal('invalid_argument', 'Invalid handle'),
    new Error('Unrecognized key: "handle"')
  ]) {
    expect(isUnsupportedBotHandleUpdate(error)).toBe(false)
  }
})
