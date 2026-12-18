import { describe, expect, it } from 'vitest'
import {
  SYNCHRONIZED_OUTPUT_END_SEQUENCE as ESU,
  SYNCHRONIZED_OUTPUT_START_SEQUENCE as BSU,
  scanSynchronizedOutput
} from './terminal-synchronized-output-scan'

const HIDE = '\x1b[?25l'

describe('scanSynchronizedOutput cursor toggles', () => {
  it.each([
    {
      name: 'toggle inside a closed frame',
      data: `${BSU}${HIDE}x${ESU}`,
      ended: true,
      open: false
    },
    { name: 'toggle before the frame', data: `${HIDE}${BSU}x${ESU}`, ended: false, open: false },
    { name: 'toggle after the frame', data: `${BSU}x${ESU}${HIDE}`, ended: false, open: false },
    {
      name: 'toggle between frames',
      data: `${BSU}a${ESU}${HIDE}${BSU}b${ESU}`,
      ended: false,
      open: false
    },
    {
      name: 'toggle in the trailing open frame',
      data: `${BSU}a${ESU}${BSU}${HIDE}`,
      ended: false,
      open: true
    }
  ])('$name', ({ data, ended, open }) => {
    const scan = scanSynchronizedOutput(data, '', false, false)
    expect(scan.endedFrameTogglesCursor).toBe(ended)
    expect(scan.activeFrameTogglesCursor).toBe(open)
  })

  it('carries an open frame toggle into the delivery that closes it', () => {
    const first = scanSynchronizedOutput(`${BSU}${HIDE}`, '', false, false)
    const second = scanSynchronizedOutput(
      `x${ESU}`,
      first.markerTail,
      first.active,
      first.activeFrameTogglesCursor
    )
    expect(second.endedFrameTogglesCursor).toBe(true)
  })

  it('finds a toggle split across deliveries inside the frame', () => {
    const first = scanSynchronizedOutput(`${BSU}a\x1b[?2`, '', false, false)
    expect(first.activeFrameTogglesCursor).toBe(false)
    const second = scanSynchronizedOutput(`5lb${ESU}`, first.markerTail, first.active, false)
    expect(second.endedFrameTogglesCursor).toBe(true)
  })

  it('skips cursor tracking when the caller omits frame toggle state', () => {
    const scan = scanSynchronizedOutput(`${BSU}${HIDE}x${ESU}`, '', false)
    expect(scan.endedFrameTogglesCursor).toBe(false)
  })
})
