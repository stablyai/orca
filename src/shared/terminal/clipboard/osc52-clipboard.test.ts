import { describe, expect, it } from 'vitest'
import { createOsc52OscHandler, type Osc52ClipboardWriteDispatch } from './osc52-clipboard'

const osc52 = (text: string): string => `c;${btoa(text)}`

describe('OSC 52 dispatch snapshot', () => {
  it('captures the user gesture when the request arrives and keeps it with the coalesced text', async () => {
    const gesture = { recent: false }
    const dispatched: Osc52ClipboardWriteDispatch[] = []
    const written: string[] = []
    const handle = createOsc52OscHandler({
      getSettingEnabled: () => true,
      getReplaying: () => false,
      writeClipboardText: async (text) => {
        written.push(text)
      },
      getUserInitiated: () => gesture.recent,
      onWriteDispatched: (write) => {
        dispatched.push(write)
        return { onSucceeded: () => {}, onFailed: () => {} }
      }
    })

    handle(osc52('first'))
    gesture.recent = true
    handle(osc52('second'))
    // The gesture window closing before the flush must not change the arrival snapshot.
    gesture.recent = false
    await Promise.resolve()

    expect(dispatched).toEqual([{ text: 'second', userInitiated: true }])
    expect(written).toEqual(['second'])
  })

  it('reports a failed write with its own dispatch', async () => {
    const outcomes: string[] = []
    const handle = createOsc52OscHandler({
      getSettingEnabled: () => true,
      getReplaying: () => false,
      writeClipboardText: () => Promise.reject(new Error('refused')),
      onWriteDispatched: (write) => ({
        onSucceeded: () => outcomes.push(`ok:${write.text}`),
        onFailed: () => outcomes.push(`failed:${write.text}:${write.userInitiated}`)
      })
    })
    handle(osc52('copy'))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(outcomes).toEqual(['failed:copy:false'])
  })
})
