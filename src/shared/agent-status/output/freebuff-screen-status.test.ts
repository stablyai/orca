import { describe, expect, it } from 'vitest'
import { FreebuffScreenStatusTracker, splitFreebuffScreenUpdates } from './freebuff-screen-status'
import { advancePartialEscapeTail } from '../../terminal/protocol/escape/terminal-partial-escape-tail'

const WORKING_SCREEN = {
  alternate: true,
  lines: [
    'thinking...',
    '╭──────────╮',
    '│          │',
    '╰──────────╯',
    '/model to change   Chat: 1'
  ]
}

const DONE_SCREEN = {
  alternate: true,
  lines: [
    '5m left  End session',
    '╭──────────╮',
    '│          │',
    '╰──────────╯',
    '/model to change   Chat: 1'
  ]
}

function chunkBy(stream: string, size: number): string[] {
  const out: string[] = []
  for (let i = 0; i < stream.length; i += size) {
    out.push(stream.slice(i, i + size))
  }
  return out
}

describe('splitFreebuffScreenUpdates', () => {
  it('returns empty for empty input and unsplit for chunks without ESC[?2026l', () => {
    expect(splitFreebuffScreenUpdates('', '')).toEqual([])
    expect(splitFreebuffScreenUpdates('plain \x1b[32mlog\x1b[0m', '')).toEqual([
      'plain \x1b[32mlog\x1b[0m'
    ])
    expect(splitFreebuffScreenUpdates('plain', '\x1b[?2026')).toEqual(['plain'])
  })

  it('splits identically when ESC[?2026l crosses the pendingEscape boundary', () => {
    const seq = '\x1b[?2026l'
    for (let split = 1; split < seq.length; split += 1) {
      const pending = seq.slice(0, split)
      const data = `${seq.slice(split)}after`
      expect(splitFreebuffScreenUpdates(data, pending)).toEqual([seq.slice(split), 'after'])
    }
    expect(splitFreebuffScreenUpdates('frame1\x1b[?2026lframe2\x1b[?2026ltail', '')).toEqual([
      'frame1\x1b[?2026l',
      'frame2\x1b[?2026l',
      'tail'
    ])
  })
})

describe('FreebuffScreenStatusTracker', () => {
  it('stays inert for non-Freebuff output and activates mid-session across arbitrary byte splits', () => {
    const nonFreebuff = new FreebuffScreenStatusTracker(false)
    let readCount = 0
    for (const chunk of chunkBy('\x1b]0;bash\x07\x1b[?2026hworking\x1b[?2026l', 2)) {
      const res = nonFreebuff.observe(chunk, () => {
        readCount += 1
        return WORKING_SCREEN
      })
      expect(res).toBeNull()
    }
    expect(nonFreebuff.isIdentified).toBe(false)
    expect(readCount).toBe(0)

    const stream =
      'shell output\r\n' +
      '\x1b]0;Freebuff: fix parser\x07' +
      '\x1b[?2026hframe-body\x1b[?2026l' +
      '\x1b[?2026hnext-frame\x1b[?2026l'

    for (const chunkSize of [1, 2, 3, 7, stream.length]) {
      const tracker = new FreebuffScreenStatusTracker(false)
      let tail = ''
      let frameEndCount = 0
      const emitted: { state: string; prompt: string }[] = []
      for (const rawChunk of chunkBy(stream, chunkSize)) {
        const subChunks = splitFreebuffScreenUpdates(rawChunk, tail)
        for (const chunk of subChunks) {
          const prevTail = tail
          tail = advancePartialEscapeTail(prevTail, chunk)
          if ((prevTail + chunk).includes('\x1b[?2026l')) {
            frameEndCount += 1
          }
          const payload = tracker.observe(chunk, () =>
            frameEndCount < 2 ? WORKING_SCREEN : DONE_SCREEN
          )
          if (payload) {
            emitted.push({ state: payload.state, prompt: payload.prompt })
          }
        }
      }
      expect(tracker.isIdentified).toBe(true)
      expect(emitted).toEqual([
        { state: 'working', prompt: 'fix parser' },
        { state: 'done', prompt: 'fix parser' }
      ])
    }
  })

  it('reuses preScannedOscTitle and screenState options identically', () => {
    const tracker = new FreebuffScreenStatusTracker(false)
    expect(
      tracker.observe('plain', () => WORKING_SCREEN, {
        preScannedOscTitle: null,
        screenState: { insideFrame: false, hasPartialEscapeTail: false }
      })
    ).toBeNull()
    expect(tracker.isIdentified).toBe(false)

    // Identified mid-frame: synchronized output still suppresses reading the half-drawn screen.
    expect(
      tracker.observe('frame-start', () => WORKING_SCREEN, {
        preScannedOscTitle: 'Freebuff: ship fix',
        screenState: { insideFrame: true, hasPartialEscapeTail: false }
      })
    ).toBeNull()
    expect(tracker.isIdentified).toBe(true)

    expect(
      tracker.observe('frame-end', () => WORKING_SCREEN, {
        preScannedOscTitle: null,
        screenState: { insideFrame: false, hasPartialEscapeTail: false }
      })
    ).toEqual({
      state: 'working',
      agentType: 'freebuff',
      prompt: 'ship fix'
    })
  })
})
