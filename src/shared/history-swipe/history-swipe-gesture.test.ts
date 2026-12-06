import { describe, expect, it } from 'vitest'
import { HistorySwipeGesture, type HistorySwipeUpdate } from './history-swipe-gesture'

function feed(
  gesture: HistorySwipeGesture,
  gestureId: number,
  samples: [number, number][],
  blocked = false
): (HistorySwipeUpdate | null)[] {
  return samples.map(([deltaX, deltaY]) => gesture.record({ gestureId, deltaX, deltaY, blocked }))
}

describe('HistorySwipeGesture', () => {
  it('reports growing progress (unclamped up to 2.5) and navigates only when the fingers lift past the threshold', () => {
    const gesture = new HistorySwipeGesture()
    const id = gesture.begin()
    const updates = feed(gesture, id, [
      [-5, 0],
      [-7, 0],
      [-48, 0],
      [-60, 0],
      [-60, 0],
      [-240, 0]
    ])
    expect(updates[0]).toBeNull()
    expect(updates[1]).toEqual({ kind: 'progress', direction: 'back', progress: 12 / 120 })
    expect(updates[3]).toEqual({ kind: 'progress', direction: 'back', progress: 1 })
    expect(updates[4]).toEqual({ kind: 'progress', direction: 'back', progress: 1.5 })
    expect(updates[5]).toEqual({ kind: 'progress', direction: 'back', progress: 2.5 })
    expect(gesture.release()).toEqual({ kind: 'commit', direction: 'back' })
    // Momentum and the native end after the release do nothing more.
    expect(feed(gesture, id, [[-200, 0]])).toEqual([null])
    expect(gesture.end()).toBeNull()
  })

  it('cancels on release short of the threshold, or when swiped back past the start', () => {
    const gesture = new HistorySwipeGesture()
    let id = gesture.begin()
    feed(gesture, id, [[60, 0]])
    expect(gesture.end()).toEqual({ kind: 'cancel' })

    id = gesture.begin()
    feed(gesture, id, [
      [130, 0],
      [-140, 0]
    ])
    expect(gesture.end()).toEqual({ kind: 'cancel' })
  })

  it('never settles from samples alone: decelerating, stalled or zero-delta drags stay armed until the gesture ends', () => {
    const gesture = new HistorySwipeGesture()
    const id = gesture.begin()
    const updates = feed(gesture, id, [
      [-40, 0],
      [-30, 0],
      [-20, 0],
      [-15, 0],
      [-10, 0],
      [-8, 0],
      [-6, 0],
      [-4, 0],
      [-3, 0],
      [-2, 0],
      [-2, 0],
      [-1, 0],
      [-1, 0],
      [0, 0],
      [-0.5, 0]
    ])
    expect(updates.every((update) => update === null || update.kind === 'progress')).toBe(true)
    expect(gesture.isDeciding).toBe(true)
    expect(gesture.end()).toEqual({ kind: 'commit', direction: 'back' })
  })

  it('arms on a very slow drag with vertical jitter', () => {
    const gesture = new HistorySwipeGesture()
    const id = gesture.begin()
    const samples: [number, number][] = Array.from({ length: 300 }, (_, index) => [
      0.5,
      index % 2 === 0 ? 0.4 : -0.4
    ])
    const updates = feed(gesture, id, samples)
    expect(updates.at(-1)).toEqual({ kind: 'progress', direction: 'forward', progress: 150 / 120 })
    expect(gesture.end()).toEqual({ kind: 'commit', direction: 'forward' })
  })

  it('ignores vertical scrolls, diagonal flickers at lock, and scroller-owned gestures', () => {
    const gesture = new HistorySwipeGesture()
    let id = gesture.begin()
    expect(
      feed(gesture, id, [
        [1, 20],
        [-250, 0]
      ])
    ).toEqual([null, null])
    expect(gesture.end()).toBeNull()

    id = gesture.begin()
    expect(feed(gesture, id, [[-8, 6]])).toEqual([null])
    expect(gesture.end()).toBeNull()

    id = gesture.begin()
    expect(feed(gesture, id, [[-250, 0]], true)).toEqual([null])
    expect(gesture.end()).toBeNull()
  })

  it('keeps a horizontally locked swipe through vertical drift until the gesture ends', () => {
    const gesture = new HistorySwipeGesture()
    const id = gesture.begin()
    const updates = feed(gesture, id, [
      [-60, 4],
      [-70, 10],
      [-5, 60],
      [-2, 120],
      [0, 200]
    ])
    expect(updates.at(-1)).toEqual({ kind: 'progress', direction: 'back', progress: 137 / 120 })
    expect(gesture.end()).toEqual({ kind: 'commit', direction: 'back' })
  })

  it('shows the arrow again after reversing past the start within one gesture, keeping the locked direction', () => {
    const gesture = new HistorySwipeGesture()
    const id = gesture.begin()
    const updates = feed(gesture, id, [
      [-60, 5],
      [80, 8],
      [-150, 5]
    ])
    expect(updates).toEqual([
      { kind: 'progress', direction: 'back', progress: 0.5 },
      { kind: 'progress', direction: 'back', progress: 0 },
      { kind: 'progress', direction: 'back', progress: 1.25 }
    ])
    expect(gesture.end()).toEqual({ kind: 'commit', direction: 'back' })
  })

  it('rejects samples from an ended or replaced gesture', () => {
    const old = new HistorySwipeGesture().begin()
    const gesture = new HistorySwipeGesture()
    const current = gesture.begin()
    expect(feed(gesture, old, [[-250, 0]])).toEqual([null])
    gesture.end()
    expect(feed(gesture, current, [[-250, 0]])).toEqual([null])
  })

  it('ignores late or momentum samples arriving after release() in pending state', () => {
    const gesture = new HistorySwipeGesture()
    const id = gesture.begin()
    expect(feed(gesture, id, [[-4, 0]])).toEqual([null])
    expect(gesture.release()).toBeNull()
    expect(gesture.isDeciding).toBe(false)
    expect(feed(gesture, id, [[-200, 0]])).toEqual([null])
    expect(gesture.end()).toBeNull()
  })
})
