import { describe, expect, it } from 'vitest'
import type { NativeChatBlock, NativeChatMessage } from '../../native-chat-types'
import { prepareNativeChatMessages } from '../messages/native-chat-message-preparation'
import { assignNativeChatPendingOccurrence } from './native-chat-pending-occurrence'
import {
  prunePendingSends,
  rejectNativeChatPendingSend,
  visibleNativeChatPendingSends,
  type NativeChatPendingSend
} from './native-chat-pending-sends'

const row = (
  id: string,
  role: NativeChatMessage['role'],
  text: string,
  extra: NativeChatBlock[] = [],
  timestamp: number | null = null
): NativeChatMessage => ({
  id,
  role,
  source: 'transcript',
  timestamp,
  blocks: [{ type: 'text', text }, ...extra]
})
const prompt = row('prompt', 'user', 'start a long task')
const busy = row('busy', 'assistant', 'working on it')
const send = (
  id: string,
  text: string,
  imagePaths?: string[],
  overrides: Partial<NativeChatPendingSend> = {}
): NativeChatPendingSend => ({
  id,
  text,
  sentAt: 0,
  queuedDuringWorkingEpoch: 1,
  afterMessageId: busy.id,
  afterMessageTimestamp: null,
  ...(imagePaths ? { imagePaths } : {}),
  ...overrides
})
const remaining = (pending: NativeChatPendingSend[], merged: NativeChatMessage) =>
  prunePendingSends(pending, [prompt, busy, merged, row('reply', 'assistant', 'done')]).map(
    (entry) => entry.text
  )
const visible = (pending: NativeChatPendingSend[], merged: NativeChatMessage) =>
  visibleNativeChatPendingSends(pending, [prompt, busy, merged]).map((entry) => entry.text)

it('keeps Retry on a failed write when its already queued duplicate lands', () => {
  const first = send('a', 'run')
  const second = assignNativeChatPendingOccurrence([first], send('b', 'run'))
  const pending = rejectNativeChatPendingSend([first, second], first.id)
  const transcript = [busy, row('echo', 'user', 'run'), row('reply', 'assistant', 'done')]
  expect(prunePendingSends(pending, transcript)).toMatchObject([{ id: 'a', delivery: 'rejected' }])
})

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

  it('retires an image send whose own text equals its pasted path', () => {
    const pathOnly = [send('1', '/tmp/shot.png', ['/tmp/shot.png']), asks[1]!]
    const pathText = row('merged', 'user', '/tmp/shot.png /tmp/shot.png\nsecond ask')
    expect(remaining(pathOnly, pathText)).toEqual([])
    expect(visible(pathOnly, pathText)).toEqual([])
  })

  it('does not let an undelivered prefix send block delivered sends after it', () => {
    const two = row('merged', 'user', 'first ask\nsecond ask')
    const pending = [send('0', 'first'), asks[0]!, asks[1]!]
    expect(remaining(pending, two)).toEqual(['first'])
    expect(visible(pending, two)).toEqual(['first'])
  })

  it('does not reuse an exact-matched multiline row to retire undelivered sends across passes', () => {
    const multiline = row('merged', 'user', 'first ask\nsecond ask')
    const transcript = [prompt, busy, multiline, row('reply', 'assistant', 'done')]
    const pending = [
      send('0', 'never delivered'),
      send('1', 'first ask\nsecond ask'),
      asks[0]!,
      asks[1]!
    ]
    const afterFirstPrune = prunePendingSends(pending, transcript)
    expect(afterFirstPrune.map((entry) => entry.text)).toEqual([
      'never delivered',
      'first ask',
      'second ask'
    ])
    expect(visibleNativeChatPendingSends(afterFirstPrune, transcript).map((e) => e.text)).toEqual([
      'never delivered',
      'first ask',
      'second ask'
    ])
    expect(prunePendingSends(afterFirstPrune, transcript).map((e) => e.text)).toEqual([
      'never delivered',
      'first ask',
      'second ask'
    ])
  })

  it('does not reuse a glued row across prunes or paging for duplicate identical sends', () => {
    const dupRow = row('m1', 'user', 'go\ngo')
    const laterRow = row('m2', 'user', 'x\ny')
    const reply1 = row('r1', 'assistant', 'done')
    const reply2 = row('r2', 'assistant', 'done 2')
    const pending = [
      send('1', 'go'),
      send('2', 'go', undefined, { matchingOccurrence: 2 }),
      send('3', 'go', undefined, { matchingOccurrence: 3 }),
      send('4', 'go', undefined, { matchingOccurrence: 4 }),
      send('x', 'x'),
      send('y', 'y')
    ]
    const afterFirst = prunePendingSends(pending, [prompt, busy, dupRow, reply1])
    expect(afterFirst.map((entry) => entry.id)).toEqual(['3', '4', 'x', 'y'])
    const afterPagedPrune = prunePendingSends(afterFirst, [busy, laterRow, reply2])
    expect(afterPagedPrune.map((entry) => entry.id)).toEqual(['3', '4'])
    const restored = [prompt, busy, dupRow, reply1, laterRow, reply2]
    expect(visibleNativeChatPendingSends(afterPagedPrune, restored).map((e) => e.id)).toEqual([
      '3',
      '4'
    ])
    expect(prunePendingSends(afterPagedPrune, restored).map((e) => e.id)).toEqual(['3', '4'])
  })

  it('retires mixed merged and later exact repetitions in transcript order', () => {
    const pending = [
      send('1', 'alpha'),
      send('2', 'beta'),
      send('3', 'alpha', undefined, { matchingOccurrence: 2 })
    ]
    const transcript = [
      prompt,
      busy,
      row('m1', 'user', 'alpha\nbeta'),
      row('r1', 'assistant', 'first reply'),
      row('m2', 'user', 'alpha'),
      row('r2', 'assistant', 'second reply')
    ]
    expect(prunePendingSends(pending, transcript)).toEqual([])
    expect(visibleNativeChatPendingSends(pending, transcript)).toEqual([])
  })

  it('retires a continuation followed by glued sends without loosening unrelated rows', () => {
    const pending = [send('1', 'first\\'), send('2', 'second'), send('3', 'third')]
    const lineThenGlued = row('merged', 'user', 'first\nsecond third')
    expect(remaining(pending, lineThenGlued)).toEqual([])
    expect(visible(pending, lineThenGlued)).toEqual([])

    const adjacentGlued = row('merged', 'user', 'firstsecond\nthird')
    expect(remaining(pending, adjacentGlued)).toEqual([])
    expect(visible(pending, adjacentGlued)).toEqual([])

    const unrelated = [send('0', 'first'), send('1', 'ask'), asks[1]!, send('3', 'unrelated\\')]
    expect(remaining(unrelated, row('merged', 'user', 'first ask\nsecond ask'))).toEqual([
      'first',
      'ask',
      'second ask',
      'unrelated\\'
    ])

    const ambiguousContinuation = [send('0', 'first'), send('1', 'first\\'), send('2', 'second')]
    expect(remaining(ambiguousContinuation, row('merged', 'user', 'first\nsecond'))).toEqual([
      'first',
      'first\\',
      'second'
    ])

    const literalBackslash = [send('0', 'first'), send('1', 'ask'), send('2', 'tail\\')]
    expect(remaining(literalBackslash, row('merged', 'user', 'first ask\ntail\\'))).toEqual([
      'first',
      'ask',
      'tail\\'
    ])

    const lineContinuation = [send('0', 'first'), asks[0]!, send('2', 'ask'), send('3', 'tail\\')]
    expect(remaining(lineContinuation, row('merged', 'user', 'first ask\ntail\nmore'))).toEqual([
      'first',
      'ask'
    ])
  })

  it('enforces newline boundaries and rejects ambiguous line or space-glued splits', () => {
    const pending = [send('0', 'first'), asks[0]!, send('2', 'ask'), asks[1]!]
    const newlineMerged = row('merged', 'user', 'first ask\nsecond ask')
    expect(remaining(pending, newlineMerged)).toEqual(['first', 'ask'])
    expect(visible(pending, newlineMerged)).toEqual(['first', 'ask'])

    const spaceMerged = row('merged', 'user', 'first ask second ask')
    expect(remaining(pending, spaceMerged)).toEqual(['first', 'first ask', 'ask', 'second ask'])
    expect(visible(pending, spaceMerged)).toEqual(['first', 'first ask', 'ask', 'second ask'])

    expect(remaining([send('0', 'first'), send('1', 'ask'), asks[1]!], newlineMerged)).toEqual([
      'first',
      'ask',
      'second ask'
    ])
    expect(remaining([send('0', 'first ask second'), send('1', 'ask')], newlineMerged)).toEqual([
      'first ask second',
      'ask'
    ])

    const lineShapeAmbiguous = [send('0', 'a\nb'), send('1', 'a b'), send('2', 'c')]
    expect(remaining(lineShapeAmbiguous, row('merged', 'user', 'a b\nc'))).toEqual([
      'a\nb',
      'a b',
      'c'
    ])
  })

  it('does not treat separate text blocks as newlines', () => {
    const multiBlock: NativeChatMessage = {
      id: 'merged',
      role: 'user',
      source: 'transcript',
      timestamp: null,
      blocks: [
        { type: 'text', text: 'a' },
        { type: 'text', text: 'b c' }
      ]
    }
    expect(remaining([send('1', 'a b'), send('2', 'c')], multiBlock)).toEqual([])
  })

  it('does not credit a claimed glued row or incomplete whole send across exact/glued passes', () => {
    const exactRow = row('m1', 'user', 'alpha\nbeta')
    const foldedRow = row('m2', 'user', 'alpha\nbeta')
    const r1 = row('r1', 'assistant', 'r1')
    const r2 = row('r2', 'assistant', 'r2')
    const pending = [
      send('whole-1', 'alpha\nbeta'),
      send('whole-2', 'alpha\nbeta', undefined, { matchingOccurrence: 2 }),
      send('a', 'alpha'),
      send('b', 'beta')
    ]
    const afterExact = prunePendingSends(pending, [prompt, busy, exactRow, r1])
    expect(afterExact.map((e) => e.id)).toEqual(['whole-2', 'a', 'b'])
    // While exactRow is paged out, whole-2 still needs occurrence 2; foldedRow must not split into a+b.
    const whilePagedOut = prunePendingSends(afterExact, [busy, foldedRow, r2])
    expect(whilePagedOut.map((e) => e.id)).toEqual(['whole-2', 'a', 'b'])
    // Once a glued row retires a+b, it must never later count toward whole-2's exact occurrence.
    const gluedOnly = prunePendingSends(
      [send('a', 'alpha'), send('b', 'beta')],
      [busy, foldedRow, r2]
    )
    expect(gluedOnly).toEqual([])
    const carriedWhole = [
      send('whole-2', 'alpha\nbeta', undefined, {
        matchingOccurrence: 2,
        claimedUserRowIds: ['m1'],
        claimedGluedRowIds: ['m2']
      })
    ]
    expect(
      prunePendingSends(carriedWhole, [prompt, busy, exactRow, r1, foldedRow, r2]).map((e) => e.id)
    ).toEqual(['whole-2'])
  })

  it('does not let an older send with an unmatched boundary block newer glued sends', () => {
    const timedPrompt = row('prompt', 'user', 'start', [], 1000)
    const timedBusy = row('busy', 'assistant', 'working', [], 1100)
    const timedMerged = row('merged', 'user', 'first ask\nsecond ask', [], 1200)
    const timedReply = row('reply', 'assistant', 'done', [], 1300)
    const pending = [
      send('0', 'first ask', undefined, {
        afterMessageId: null,
        afterMessageTimestamp: null,
        sentAt: 5000
      }),
      asks[0]!,
      asks[1]!
    ]
    expect(
      prunePendingSends(pending, [timedPrompt, timedBusy, timedMerged, timedReply]).map(
        (entry) => entry.id
      )
    ).toEqual(['0'])
    expect(
      visibleNativeChatPendingSends(pending, [timedPrompt, timedBusy, timedMerged]).map(
        (entry) => entry.id
      )
    ).toEqual(['0'])
  })
})

// Claude records a plugin skill by its full name, whichever name was sent.
describe('plugin skill invocation', () => {
  const skillRow = (id: string) =>
    row(
      id,
      'user',
      '<command-message>plugin:skill</command-message>\n<command-name>/plugin:skill</command-name>\n<command-args>hello</command-args>'
    )
  const afterTurns = (pending: NativeChatPendingSend[], ...rows: NativeChatMessage[]) =>
    prunePendingSends(
      pending,
      prepareNativeChatMessages(
        [
          prompt,
          busy,
          ...rows.flatMap((user) => [user, row(`${user.id}-reply`, 'assistant', 'ok')])
        ],
        'claude'
      )
    ).map((entry) => entry.id)

  it('retires the echo of either name, and only when the arguments match', () => {
    expect(afterTurns([send('1', '/plugin:skill hello')], skillRow('a'))).toEqual([])
    expect(afterTurns([send('1', '/skill hello')], skillRow('a'))).toEqual([])
    expect(afterTurns([send('1', '/plugin:skill bye')], skillRow('a'))).toEqual(['1'])
    // An unknown /a:b stays a plain prompt.
    expect(afterTurns([send('1', '/a:b hello')], row('a', 'user', '/a:b hello'))).toEqual([])
  })

  it('claims a raw or projected skill row once, leaving the other plugin pending', () => {
    const raw = skillRow('a')
    const [shown] = prepareNativeChatMessages([raw], 'claude')
    const sent = [
      send('1', '/other:skill hello'),
      send('2', '/plugin:skill hello'),
      send('3', '/skill hello')
    ]
    for (const echo of [raw, shown!]) {
      const read = [busy, echo, row('reply', 'assistant', 'done')]
      const pending = prunePendingSends(sent, read)
      const again = prunePendingSends(pending, read)
      expect(again.map((entry) => entry.id)).toEqual(['1', '3'])
      expect(afterTurns(again, skillRow('b'))).toEqual(['1'])
    }
  })
})
