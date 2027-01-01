import { describe, expect, it } from 'vitest'
import {
  choiceHolds,
  closedThreadDoneAt,
  findThreadRecord,
  parseThreadRecords,
  putThreadRecord,
  type ThreadRecord,
  type ThreadRecords
} from './thread-record'

const DAY = 24 * 60 * 60 * 1000
const early: ThreadRecord = {
  workspace: 'repo::/work/a',
  agent: 'claude',
  pane: 'tab-1:leaf-1',
  choice: { state: 'done', at: 100 }
}

const never = () => false

describe('thread records', () => {
  it('keeps a choice made before the agent reported its session', () => {
    const reported = { ...early, provider: 'session-1' }
    const saved = putThreadRecord({}, early, never).records
    expect(findThreadRecord(saved, reported)?.choice).toEqual({ state: 'done', at: 100 })

    const rekeyed = putThreadRecord(saved, reported, never).records
    expect(Object.keys(rekeyed)).toEqual(['["repo::/work/a","terminal","claude","session-1"]'])
    // The same session, resumed in another pane.
    expect(findThreadRecord(rekeyed, { ...reported, pane: 'tab-9:leaf-9' })?.choice?.at).toBe(100)
  })

  it('does not give a pane another session its record', () => {
    const saved = putThreadRecord({}, { ...early, provider: 'session-1' }, never).records
    expect(findThreadRecord(saved, { ...early, provider: 'session-2' })).toBeUndefined()
  })

  it('drops the oldest record past the limit, but never a snoozed one', () => {
    const at = (time: number): ThreadRecord => ({
      ...early,
      pane: `tab-${time}:leaf`,
      last: { title: 'A', at: 1000 + time }
    })
    let saved: ThreadRecords = {}
    for (let time = 0; time <= 300; time += 1) {
      saved = putThreadRecord(saved, at(time), ({ pane }) => pane === at(0).pane).records
    }
    expect(findThreadRecord(saved, at(0))).toBeDefined()
    expect(Object.keys(putThreadRecord(saved, at(301), never).records)).toHaveLength(300)
  })

  it('ends Done on a newer turn alone, by the turn clock when it knows one', () => {
    expect(choiceHolds({ state: 'done', at: 100, turn: 50 }, 50)).toBe(true)
    expect(choiceHolds({ state: 'done', at: 100, turn: 50 }, 51)).toBe(false)
    expect(choiceHolds({ state: 'done', at: 100 }, 90)).toBe(true)
    expect(choiceHolds({ state: 'done', at: 100 }, undefined)).toBe(true)
  })

  it('settles a closed thread a week after its last activity or choice', () => {
    const closed = { ...early, choice: undefined, last: { title: 'A', at: 0 } }
    expect(closedThreadDoneAt(closed, 7 * DAY - 1)).toBeUndefined()
    expect(closedThreadDoneAt(closed, 8 * DAY)).toBe(7 * DAY)
    const reopened = { ...closed, choice: { state: 'open' as const, at: 2 * DAY } }
    expect(closedThreadDoneAt(reopened, 8 * DAY)).toBeUndefined()
  })

  it('drops a damaged record and keeps the others', () => {
    const good = { ...early, last: { title: 'A', at: 1 } }
    expect(
      parseThreadRecords({
        good,
        noPane: { ...good, pane: undefined },
        badChoice: { ...good, choice: { state: 'gone', at: 1 } },
        badClock: { ...good, last: { title: 'A', at: 'x' } },
        text: 'text'
      })
    ).toEqual({ good })
    expect(parseThreadRecords([good])).toEqual({})
  })
})
