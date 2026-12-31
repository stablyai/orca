import { expect, it } from 'vitest'
import {
  encodeServeSimDigitalCrownFrame,
  encodeServeSimHardwareButtonFrame
} from './emulator-hardware-frame'

const decode = (frame: Uint8Array) => ({
  tag: frame[0],
  payload: JSON.parse(new TextDecoder().decode(frame.subarray(1)))
})

// serve-sim's helper reads tag 4 as a HID button (page/usage/phase) and tag 10 as a crown turn.
it('encodes hardware buttons and crown turns in the frames serve-sim decodes', () => {
  const down = encodeServeSimHardwareButtonFrame({
    button: 'digital-crown',
    page: 12,
    usage: 64,
    phase: 'down'
  })
  expect(decode(down)).toEqual({
    tag: 4,
    payload: { button: 'digital-crown', page: 12, usage: 64, phase: 'down' }
  })
  expect(decode(encodeServeSimDigitalCrownFrame(-120))).toEqual({
    tag: 10,
    payload: { delta: -120 }
  })
})
