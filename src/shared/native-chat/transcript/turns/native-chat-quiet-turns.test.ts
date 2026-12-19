import { expect, it } from 'vitest'
import { seededItemMailRow } from '../../../bots/bot-item-mail.test-fixture'
import type { NativeChatMessage } from '../../native-chat-types'
import { nativeChatActingTurnKeys } from './native-chat-acting-turns'
import { nativeChatAutomationTurnKeys } from './native-chat-automation-turns'
import { nativeChatQuietTurns, nativeChatUndrawnQuietAnswers } from './native-chat-quiet-turns'
import { foldToolMessages } from '../../tools/native-chat-tool-fold'
import {
  AGENT_SESSION_REPLY_BOUNDARY_FRAME,
  AGENT_SESSION_REPLY_BOUNDARY_TEXT
} from '../../../agent-session/journal/agent-session-reply-boundary'
import { nativeChatTurnAnswerRows, nativeChatTurnFoldRow } from '../folding/native-chat-turn-fold'

let clock = 0
const say = (id: string, text: string): NativeChatMessage => ({
  id,
  role: 'assistant',
  source: 'transcript',
  timestamp: (clock += 1),
  blocks: [{ type: 'text', text }]
})
const run = (id: string, command: string, name = 'Bash'): NativeChatMessage => ({
  id,
  role: 'assistant',
  source: 'transcript',
  timestamp: (clock += 1),
  blocks: [{ type: 'tool-call', name, input: { command }, callId: id, state: 'completed' }]
})
const image = (id: string, path: string): NativeChatMessage => ({
  id,
  role: 'assistant',
  source: 'transcript',
  timestamp: (clock += 1),
  blocks: [{ type: 'image-ref', path }]
})

// One turn's agent rows, as a group room's member turn reads them.
function undrawn(
  rows: NativeChatMessage[],
  working: boolean,
  turnKeys: string[] = rows.map(() => 'turn')
): number[] {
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

it('keeps a report followed by a marker in its own row', () => {
  const report = say('report', 'The job finished.')
  const marker = say('end', 'NO_REPLY')
  const completed = { turn: { startedAt: 0, workedSeconds: 1, thinking: false } }
  expect(
    nativeChatQuietTurns([report, marker], ['turn', 'turn'], completed, () => false).turns.size
  ).toBe(0)
  const commentary = nativeChatQuietTurns(
    foldToolMessages([report, run('tool', 'ls'), marker]),
    ['turn', 'turn'],
    completed,
    () => false
  )
  expect([...commentary.turns]).toEqual(['turn'])

  const afterCleanup = foldToolMessages([report, run('tool', '', 'TaskStop'), marker])
  expect(
    nativeChatQuietTurns(afterCleanup, ['turn', 'turn'], completed, () => false).turns.size
  ).toBe(0)
  expect([
    ...nativeChatTurnAnswerRows(
      afterCleanup.map((row) => nativeChatTurnFoldRow(row, 'turn', undefined, true))
    )
  ]).toContain(0)
})

it('recovers prose before cleanup only when the final answer is a standalone marker', () => {
  const answerRows = (...final: string[]) =>
    nativeChatTurnAnswerRows(
      foldToolMessages([
        say('earlier', 'Earlier prose.'),
        run('stop', '', 'TaskStop'),
        ...final.map((text, index) => say(`final-${index}`, text))
      ]).map((row) => nativeChatTurnFoldRow(row, 'turn', undefined, true))
    )
  expect(answerRows('Final answer.')).toEqual(new Set([1]))
  expect(answerRows('Final answer.\nNO_REPLY')).toEqual(new Set([1]))
  expect(answerRows('Final answer.', 'NO_REPLY')).toEqual(new Set([1, 2]))
  expect(answerRows('NO_REPLY', 'NO_REPLY')).toContain(0)
})

it('keeps the report when cleanup pairs across standalone marker rows', () => {
  const manage = (id: string, action: 'status' | 'kill', taskId: string): NativeChatMessage => ({
    ...run(id, '', 'manage_task'),
    blocks: [
      {
        type: 'tool-call',
        callId: id,
        name: 'manage_task',
        state: 'completed',
        input: { Action: action, TaskId: taskId }
      }
    ]
  })
  const answers = (taskId: string) =>
    nativeChatTurnAnswerRows(
      foldToolMessages([
        say('report', 'The job finished.'),
        run('stop', '', 'TaskStop'),
        say('marker-before-lookup', 'NO_REPLY'),
        manage('lookup', 'status', 'a'),
        say('marker-before-kill', 'NO_REPLY'),
        manage('kill', 'kill', taskId)
      ]).map((row) => nativeChatTurnFoldRow(row, 'turn', undefined, true))
    )
  expect(answers('a')).toContain(0)
  expect(answers('b')).not.toContain(0)
})

it('retains a report closed by a Stop-hook send-back before a later answer', () => {
  const report = say('report', 'The job finished.')
  const hook: NativeChatMessage = {
    ...say('hook', ''),
    role: 'system',
    blocks: [{ type: 'text', text: 'Try again.', presentation: 'hook-sent-back' }]
  }
  const messages = foldToolMessages([
    report,
    run('stop', '', 'TaskStop'),
    say('marker', 'NO_REPLY'),
    hook,
    say('answer', 'Follow-up.')
  ])
  const answers = nativeChatTurnAnswerRows(
    messages.map((row) => nativeChatTurnFoldRow(row, 'turn', undefined, true))
  )
  expect([...answers].map((index) => messages[index]?.id)).toContain('report')
})

it('reads no "Nothing to report" in a settled turn that drew an image', () => {
  const shot = image('shot', '/tmp/a.png')
  expect(undrawn([say('wait', 'NO_REPLY'), shot], false)).toEqual([0])
  expect(undrawn([shot, say('done', 'NO_REPLY')], false)).toEqual([1])
  const together: NativeChatMessage = {
    ...shot,
    blocks: [...shot.blocks, { type: 'text', text: 'NO_REPLY' }]
  }
  expect([...nativeChatActingTurnKeys([together], ['turn'])]).toEqual(['turn'])
})

it("keeps a turn's marker when only a later turn draws an image", () => {
  const rows = [say('wait', 'NO_REPLY'), say('later', 'NO_REPLY'), image('shot', '/tmp/a.png')]
  expect(undrawn(rows, false, ['first', 'second', 'second'])).toEqual([1])
})

it('preserves an earlier reply across a reply boundary or durable task card when a wakeup ends in NO_REPLY', () => {
  const boundary: NativeChatMessage = {
    id: 'boundary',
    role: 'system',
    source: 'transcript',
    timestamp: (clock += 1),
    blocks: [
      {
        type: 'text',
        text: AGENT_SESSION_REPLY_BOUNDARY_TEXT,
        providerFrame: {
          ...AGENT_SESSION_REPLY_BOUNDARY_FRAME,
          payload: { head: '', byteLength: 0, digest: '', truncated: false }
        }
      }
    ]
  }
  const completed = { turn: { startedAt: 0, workedSeconds: 10, thinking: false } }
  const afterBoundary = foldToolMessages([
    say('report', 'Full answer.'),
    boundary,
    run('wakeup-check', 'cat status'),
    say('marker', 'NO_REPLY')
  ])
  expect(
    nativeChatQuietTurns(
      afterBoundary,
      afterBoundary.map(() => 'turn'),
      completed,
      () => false
    ).turns.size
  ).toBe(0)

  const bothQuiet = foldToolMessages([
    say('quiet-1', 'NO_REPLY'),
    boundary,
    run('wakeup-check-2', 'cat status'),
    say('quiet-2', 'NO_REPLY')
  ])
  expect([
    ...nativeChatQuietTurns(
      bothQuiet,
      bothQuiet.map(() => 'turn'),
      completed,
      () => false
    ).turns
  ]).toEqual(['turn'])

  const taskCard: NativeChatMessage = {
    id: 'bg-task',
    role: 'system',
    source: 'transcript',
    timestamp: (clock += 1),
    blocks: [
      {
        type: 'background-task',
        taskId: 't1',
        kind: 'command',
        label: 'orca worktree rm',
        state: 'done'
      }
    ]
  }
  const withTaskCard = [say('report-2', 'Full answer.'), taskCard, say('marker-2', 'NO_REPLY')]
  const answers = nativeChatTurnAnswerRows(
    withTaskCard.map((row) => nativeChatTurnFoldRow(row, 'turn', undefined, true))
  )
  expect(answers.has(0)).toBe(true)
})

it('hides the item mail that opened a turn once the turn settles with nothing said', () => {
  const opener = seededItemMailRow('mail', [{ wake: { by: 'orca', kind: 'checkIn' } }])
  const hiddenRows = (reply: string, settled: boolean) => [
    ...nativeChatQuietTurns(
      [opener, say('reply', reply)],
      ['mail', 'mail'],
      settled ? { mail: { startedAt: 0, workedSeconds: 1, thinking: false } } : {},
      () => false
    ).rows
  ]
  expect(hiddenRows('NO_REPLY', false)).toEqual([])
  expect(hiddenRows('NO_REPLY', true)).toContain(0)
  expect(hiddenRows('Picked it back up.', true)).toEqual([])
})
