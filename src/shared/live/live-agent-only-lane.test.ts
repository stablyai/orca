import { describe, expect, it } from 'vitest'
import { LiveAgentOnlyLane } from './live-agent-only-lane'
import type { LiveTurn } from './live-session-protocol'

const turn = (text: string): LiveTurn => ({ id: text, text, segments: [], reason: 'pause' })

function laneWithSlowChat() {
  let answer = (_taken: boolean): void => {}
  const lane = new LiveAgentOnlyLane(
    () => ({
      send: () => new Promise<boolean>((resolve) => (answer = resolve)),
      isWorking: () => false,
      interrupt: () => {}
    }),
    { now: () => 0, setTimer: () => () => {} },
    { onOutbox: () => {}, onNotice: () => {} }
  )
  lane.accept({ type: 'turn_end', turn: turn('first') })
  lane.accept({ type: 'turn_end', turn: turn('second') })
  return { lane, answer: (taken: boolean) => answer(taken) }
}

describe('LiveAgentOnlyLane', () => {
  it('hands back the turn that was being sent only when the chat turns it down', async () => {
    const accepted = laneWithSlowChat()
    const closedWhileSending = accepted.lane.close()
    accepted.answer(true)
    expect(closedWhileSending.unsent.map((left) => left.text)).toEqual(['second'])
    expect(await closedWhileSending.refused).toBeNull()

    const refused = laneWithSlowChat()
    const closed = refused.lane.close()
    refused.answer(false)
    expect((await closed.refused)?.text).toBe('first')
  })
})
