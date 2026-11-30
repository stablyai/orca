import { expect, it } from 'vitest'
import type { NativeChatMessage } from '../../native-chat-types'
import { nativeChatActingTurnKeys } from './native-chat-acting-turns'
import { nativeChatAutomationTurnKeys } from './native-chat-automation-turns'
import { nativeChatUndrawnQuietAnswers } from './native-chat-quiet-turns'

let clock = 0
const say = (id: string, text: string): NativeChatMessage => ({
  id,
  role: 'assistant',
  source: 'transcript',
  timestamp: (clock += 1),
  blocks: [{ type: 'text', text }]
})
const run = (id: string, command: string): NativeChatMessage => ({
  id,
  role: 'assistant',
  source: 'transcript',
  timestamp: (clock += 1),
  blocks: [{ type: 'tool-call', name: 'Bash', input: { command }, callId: id, state: 'completed' }]
})

// One turn's agent rows, as a group room's member turn reads them.
function undrawn(rows: NativeChatMessage[], working: boolean): number[] {
  const turnKeys = rows.map(() => 'turn')
  return [
    ...nativeChatUndrawnQuietAnswers(rows, turnKeys, {
      automationTurns: nativeChatAutomationTurnKeys(rows, turnKeys),
      actingTurns: nativeChatActingTurnKeys(rows, turnKeys),
      working: () => working
    })
  ]
}

it('keeps the last marker of a settled turn that did nothing, to read "Nothing to report"', () => {
  expect(
    undrawn([say('wait', 'NO_REPLY'), run('ls', 'ls'), say('done', '\n\nNO_REPLY')], false)
  ).toEqual([0])
})

it('leaves out the marker of a settled turn that acted', () => {
  expect(undrawn([run('post', 'gh pr comment 1 -b hi'), say('done', 'NO_REPLY')], false)).toEqual([
    1
  ])
})

it('leaves out every marker while the turn works', () => {
  expect(undrawn([run('build', 'pnpm build'), say('wait', 'NO_REPLY')], true)).toEqual([1])
})

it('draws answers that say something before the marker', () => {
  expect(undrawn([say('done', 'Done. NO_REPLY')], false)).toEqual([])
})
