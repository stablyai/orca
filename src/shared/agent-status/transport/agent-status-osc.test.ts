import { describe, expect, it } from 'vitest'
import { createAgentStatusOscProcessor } from './agent-status-osc'

describe('createAgentStatusOscProcessor', () => {
  it('removes Windows and WSL attachments before a long path crowds out the request', () => {
    const directory = '\\folder'.repeat(30)
    const prompt = String.raw`@"C:\Users\Some Name${directory}\image.png" @\\wsl.localhost\Ubuntu\tmp\notes.txt Fix @src/foo.ts`
    const frame = JSON.stringify({ state: 'working', prompt })
    const { payloads } = createAgentStatusOscProcessor()(`\x1b]9999;${frame}\x07`)
    expect(payloads[0]?.prompt).toBe('Fix @src/foo.ts')
  })

  it('keeps the request after a quoted Windows folder ending in a backslash', () => {
    const prompt = String.raw`@"C:\Program Files\" Fix the parser`
    const frame = JSON.stringify({ state: 'working', prompt })
    const { payloads } = createAgentStatusOscProcessor()(`\x1b]9999;${frame}\x07`)
    expect(payloads[0]?.prompt).toBe('Fix the parser')
  })

  it('preserves every split of prefixes, JSON, and both terminators across independent streams', () => {
    const stream =
      'before😀\x1b]9999;{"state":"working","prompt":"漢字"}\x07between' +
      '\x1b]9999;{"state":"done"}\x1b\\after'
    const expected = {
      cleanData: 'before😀betweenafter',
      payloads: [
        { state: 'working', prompt: '漢字' },
        { state: 'done', prompt: '' }
      ],
      lastPayloadCleanOffset: 'before😀between'.length
    }
    const other = createAgentStatusOscProcessor()

    for (let split = 0; split <= stream.length; split += 1) {
      const process = createAgentStatusOscProcessor()
      const first = process(stream.slice(0, split))
      expect(other('\x1b]9999;{"state":"blocked"}\x07').payloads).toEqual([
        { state: 'blocked', prompt: '' }
      ])
      const second = process(stream.slice(split))

      expect(first.cleanData + second.cleanData, `split ${split}`).toBe(expected.cleanData)
      expect([...first.payloads, ...second.payloads], `split ${split}`).toEqual(expected.payloads)
      const lastOffset =
        second.lastPayloadCleanOffset === null
          ? first.lastPayloadCleanOffset
          : first.cleanData.length + second.lastPayloadCleanOffset
      expect(lastOffset, `split ${split}`).toBe(expected.lastPayloadCleanOffset)
    }
  })
})
