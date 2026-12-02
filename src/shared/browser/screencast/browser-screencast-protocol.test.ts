import { describe, expect, it } from 'vitest'
import {
  BrowserScreencastOpcode,
  decodeBrowserScreencastControlMessage,
  encodeBrowserScreencastAck,
  encodeBrowserScreencastFrame,
  encodeBrowserScreencastUpdateViewport,
  isBrowserScreencastFrameBytes
} from './browser-screencast-protocol'

describe('browser screencast binary control protocol', () => {
  it('round-trips Ack and UpdateViewport control frames and rejects malformed frames', () => {
    const ackBytes = encodeBrowserScreencastAck(42)
    expect(isBrowserScreencastFrameBytes(ackBytes)).toBe(false)
    expect(decodeBrowserScreencastControlMessage(ackBytes)).toEqual({
      opcode: BrowserScreencastOpcode.Ack,
      seq: 42
    })

    const viewportBytes = encodeBrowserScreencastUpdateViewport({
      viewportWidth: 1440,
      viewportHeight: 900,
      deviceScaleFactor: 2,
      mobile: false,
      maxWidth: 3840,
      maxHeight: 2160
    })
    expect(isBrowserScreencastFrameBytes(viewportBytes)).toBe(false)
    expect(decodeBrowserScreencastControlMessage(viewportBytes)).toEqual({
      opcode: BrowserScreencastOpcode.UpdateViewport,
      viewportWidth: 1440,
      viewportHeight: 900,
      deviceScaleFactor: 2,
      mobile: false,
      maxWidth: 3840,
      maxHeight: 2160
    })

    const frameBytes = encodeBrowserScreencastFrame({
      opcode: BrowserScreencastOpcode.Frame,
      seq: 1,
      format: 'jpeg',
      metadata: { deviceWidth: 1440, deviceHeight: 900 },
      image: new Uint8Array([0xff, 0xd8, 0xff, 0xd9])
    })
    expect(isBrowserScreencastFrameBytes(frameBytes)).toBe(true)
    expect(decodeBrowserScreencastControlMessage(frameBytes)).toBeNull()
    expect(decodeBrowserScreencastControlMessage(new Uint8Array([0x62, 1, 2]))).toBeNull()
  })
})
