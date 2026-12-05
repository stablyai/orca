import { describe, expect, it } from 'vitest'
import type { NativeChatBlock, NativeChatMessage } from '../../native-chat-types'
import { prunePendingSends, type NativeChatPendingSend } from './native-chat-pending-sends'

const row = (
  id: string,
  role: NativeChatMessage['role'],
  text: string,
  extra: NativeChatBlock[] = []
): NativeChatMessage => ({
  id,
  role,
  source: 'transcript',
  timestamp: null,
  blocks: [{ type: 'text', text }, ...extra]
})
const prompt = row('prompt', 'user', 'start a long task')
const busy = row('busy', 'assistant', 'working on it')
const send = (id: string, text: string, imagePaths?: string[]): NativeChatPendingSend => ({
  id,
  text,
  sentAt: 0,
  queuedDuringWorkingEpoch: 1,
  afterMessageId: busy.id,
  afterMessageTimestamp: null,
  ...(imagePaths ? { imagePaths } : {})
})
const remaining = (pending: NativeChatPendingSend[], merged: NativeChatMessage) =>
  prunePendingSends(pending, [prompt, busy, merged, row('reply', 'assistant', 'done')]).map(
    (entry) => entry.text
  )

// Claude Code delivers prompts typed during a turn as one user record joined by newlines.
describe('merged prompt', () => {
  const merged = row('merged', 'user', 'first ask\nsecond ask\nthird ask')
  const asks = [send('1', 'first ask'), send('2', 'second ask'), send('3', 'third ask')]
  const withLost = [asks[0]!, send('lost', 'never delivered'), asks[1]!, asks[2]!]
  const later = send('4', 'later ask')
  const image = [send('1', 'look at this', ['/tmp/shot.png']), ...asks.slice(1)]

  it('retires each send it carries', () => {
    expect(remaining(asks, merged)).toEqual([])
  })

  it('keeps an older send it does not carry', () => {
    expect(remaining([send('0', 'never delivered'), ...asks], merged)).toEqual(['never delivered'])
  })

  it('keeps a send inside the run it does not carry', () => {
    expect(remaining(withLost, merged)).toEqual(['never delivered'])
  })

  it('keeps a send after the run', () => {
    expect(remaining([...asks, later], merged)).toEqual(['later ask'])
    expect(remaining([...withLost, later], merged)).toEqual(['never delivered', 'later ask'])
  })

  it('retires an image send shown with its image marker', () => {
    const marked = row('merged', 'user', '[Image #1] look at this\nsecond ask\nthird ask', [
      { type: 'image-ref', path: '/tmp/shot.png' }
    ])
    expect(remaining(image, marked)).toEqual([])
  })

  it('retires an image send whose pasted path stays ahead of its text', () => {
    const pathText = row('merged', 'user', '/tmp/shot.png look at this\nsecond ask\nthird ask')
    expect(remaining(image, pathText)).toEqual([])
  })

  it('retires an image send whose own text starts with its path', () => {
    const blurry = [send('1', '/tmp/shot.png is blurry', ['/tmp/shot.png']), asks[1]!]
    const pathText = row('merged', 'user', '/tmp/shot.png is blurry\nsecond ask')
    expect(remaining(blurry, pathText)).toEqual([])
  })
})
