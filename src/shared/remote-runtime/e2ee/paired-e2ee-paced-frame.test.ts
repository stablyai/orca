import { expect, it } from 'vitest'
import { PacedFrameAssembler } from './paired-e2ee-paced-frame'

it('refuses an empty part that is not the last, which the frame size limit would never stop', () => {
  // Kind 0x70, no flags, receipt number 1, no payload.
  expect(() => new PacedFrameAssembler().accept(Uint8Array.of(0x70, 0, 1, 0, 0, 0))).toThrow(
    'Paced frame part is empty'
  )
})
