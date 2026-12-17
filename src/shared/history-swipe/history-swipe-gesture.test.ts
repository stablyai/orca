import { describe, expect, it } from 'vitest'
import {
  HistorySwipeGesture,
  readHistorySwipeWheel,
  type HistorySwipeUpdate
} from './history-swipe-gesture'

const feed = (
  gesture: HistorySwipeGesture,
  gestureId: number,
  samples: [number, number][],
  blocked = false
): (HistorySwipeUpdate | null)[] =>
  samples.map(([deltaX, deltaY]) => gesture.record({ gestureId, deltaX, deltaY, blocked }))

describe('HistorySwipeGesture', () => {
  it('tracks capped progress, commits once on release, and ignores trailing momentum', () => {
    const gesture = new HistorySwipeGesture()
    const id = gesture.begin()
    expect(
      feed(gesture, id, [
        [-5, 0],
        [-7, 0],
        [-108, 0],
        [-240, 0]
      ])
    ).toEqual([
      null,
      { kind: 'progress', direction: 'back', progress: 0.1 },
      { kind: 'progress', direction: 'back', progress: 1 },
      { kind: 'progress', direction: 'back', progress: 2.5 }
    ])
    expect(gesture.release()).toEqual({ kind: 'commit', direction: 'back' })
    expect(feed(gesture, id, [[-200, 0]])).toEqual([null])
    expect(gesture.end()).toBeNull()
  })

  it('cancels short drags, keeps locked direction on reversal, and tolerates slow/drifting drags', () => {
    const gesture = new HistorySwipeGesture()
    let id = gesture.begin()
    feed(gesture, id, [[60, 0]])
    expect(gesture.end()).toEqual({ kind: 'cancel' })

    id = gesture.begin()
    expect(
      feed(gesture, id, [
        [-60, 5],
        [80, 8],
        [-150, 5]
      ])
    ).toEqual([
      { kind: 'progress', direction: 'back', progress: 0.5 },
      { kind: 'progress', direction: 'back', progress: 0 },
      { kind: 'progress', direction: 'back', progress: 1.25 }
    ])
    expect(gesture.end()).toEqual({ kind: 'commit', direction: 'back' })

    id = gesture.begin()
    const slow: [number, number][] = Array.from({ length: 300 }, (_, i) => [
      0.5,
      i % 2 ? -0.4 : 0.4
    ])
    expect(feed(gesture, id, slow).at(-1)).toEqual({
      kind: 'progress',
      direction: 'forward',
      progress: 1.25
    })
    expect(feed(gesture, id, [[2, 180]])).toEqual([
      { kind: 'progress', direction: 'forward', progress: 152 / 120 }
    ])
    expect(gesture.end()).toEqual({ kind: 'commit', direction: 'forward' })
  })

  it('ignores vertical, diagonal, blocked, stale-id, post-release pending, and invalid payloads', () => {
    const gesture = new HistorySwipeGesture()
    const staleId = new HistorySwipeGesture().begin()
    const cases: [[number, number][], boolean][] = [
      [
        [
          [1, 20],
          [-250, 0]
        ],
        false
      ],
      [[[-8, 6]], false],
      [[[-250, 0]], true]
    ]
    for (const [samples, blocked] of cases) {
      const id = gesture.begin()
      expect(feed(gesture, staleId, [[-250, 0]])).toEqual([null])
      expect(feed(gesture, id, samples, blocked).every((u) => u === null)).toBe(true)
      expect(gesture.end()).toBeNull()
    }
    const id = gesture.begin()
    expect(feed(gesture, id, [[-4, 0]])).toEqual([null])
    expect(gesture.release()).toBeNull()
    expect(feed(gesture, id, [[-200, 0]])).toEqual([null])
    expect(gesture.end()).toBeNull()

    expect(readHistorySwipeWheel({ gestureId: 1, deltaX: -12, deltaY: 0, blocked: false })).toEqual(
      { gestureId: 1, deltaX: -12, deltaY: 0, blocked: false }
    )
    expect(
      readHistorySwipeWheel({
        gestureId: 2,
        deltaX: -16,
        deltaY: 0,
        blocked: false,
        remotePageId: 'remote-tab-1',
        botItemPaneId: 'pane-1'
      })
    ).toEqual({
      gestureId: 2,
      deltaX: -16,
      deltaY: 0,
      blocked: false,
      remotePageId: 'remote-tab-1',
      botItemPaneId: 'pane-1'
    })
    expect(
      readHistorySwipeWheel({
        gestureId: 2,
        deltaX: -16,
        deltaY: 0,
        blocked: false,
        remotePageId: ''
      })
    ).toBeNull()
    expect(
      readHistorySwipeWheel({
        gestureId: 2,
        deltaX: -16,
        deltaY: 0,
        blocked: false,
        botItemPaneId: 42
      })
    ).toBeNull()
    expect(
      readHistorySwipeWheel({ gestureId: 1.5, deltaX: 0, deltaY: 0, blocked: false })
    ).toBeNull()
    expect(
      readHistorySwipeWheel({ gestureId: 1, deltaX: Number.NaN, deltaY: 0, blocked: false })
    ).toBeNull()
    expect(readHistorySwipeWheel({ gestureId: 1, deltaX: 0, deltaY: 0, blocked: 'no' })).toBeNull()
  })
})
