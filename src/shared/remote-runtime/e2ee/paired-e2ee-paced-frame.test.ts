import { expect, it } from 'vitest'
import { encodeMobileWebBundlePackFrame } from '../../mobile-web-bundle/pack-stream-protocol'
import { PacedFrameAssembler } from './paired-e2ee-paced-frame'

it('refuses an empty part that is not the last, which the frame size limit would never stop', () => {
  // Kind 0x76, no flags, receipt number 1, no payload.
  expect(() => new PacedFrameAssembler().accept(Uint8Array.of(0x76, 0, 1, 0, 0, 0))).toThrow(
    'Paced frame part is empty'
  )
})

it('leaves a bundle pack frame to its own reader', () => {
  const pack = encodeMobileWebBundlePackFrame({ streamId: 1, seq: 0, payload: new Uint8Array(20) })
  expect(new PacedFrameAssembler().accept(pack)).toBeNull()
})
