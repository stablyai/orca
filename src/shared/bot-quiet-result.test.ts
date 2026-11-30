import { expect, it } from 'vitest'
import { isOnlyQuietBotMarker } from './bot-quiet-result'

it('reads a message as only the marker however the model dressed it', () => {
  for (const text of ['NO_REPLY', '\n\nNO_REPLY\n', '**NO_REPLY.**', '`NO_REPLY`!']) {
    expect(isOnlyQuietBotMarker(text)).toBe(true)
  }
  for (const text of [
    '',
    '  ',
    'Done.\n\nNO_REPLY',
    'NO_REPLY NO_REPLY',
    'XNO_REPLY',
    'NO_REPLYX'
  ]) {
    expect(isOnlyQuietBotMarker(text)).toBe(false)
  }
})
