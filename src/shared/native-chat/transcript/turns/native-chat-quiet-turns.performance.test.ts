import { expect, it } from 'vitest'
import {
  AGENT_SESSION_REPLY_BOUNDARY_FRAME,
  AGENT_SESSION_REPLY_BOUNDARY_TEXT
} from '../../../agent-session/journal/agent-session-reply-boundary'
import type { NativeChatBlock, NativeChatMessage } from '../../native-chat-types'
import { nativeChatTurnAnswerRows, nativeChatTurnFoldRow } from '../folding/native-chat-turn-fold'
import { nativeChatQuietTurns } from './native-chat-quiet-turns'

it.each([100, 1000])(
  'reuses cleanup results for %i settled turns during a live update',
  (count) => {
    let cleanupChecks = 0
    const rows: NativeChatMessage[] = []
    const turnKeys: string[] = []
    const settled = { workedSeconds: 1, startedAt: 0, thinking: false }
    const completedByTurn = Object.fromEntries(
      Array.from({ length: count }, (_, index) => {
        const key = String(index)
        rows.push(
          {
            id: `report-${key}`,
            role: 'assistant',
            timestamp: 0,
            source: 'transcript',
            blocks: [
              { type: 'text', text: 'Report.' },
              {
                type: 'tool-call',
                callId: key,
                name: 'TaskStop',
                input: { task_id: key },
                state: 'completed',
                get exitCode() {
                  cleanupChecks++
                  return 0
                }
              }
            ]
          },
          {
            id: `marker-${key}`,
            role: 'assistant',
            timestamp: 0,
            source: 'transcript',
            blocks: [{ type: 'text', text: 'NO_REPLY' }]
          }
        )
        turnKeys.push(key, key)
        return [key, settled]
      })
    )
    const project = (text: string, history = rows) =>
      nativeChatQuietTurns(
        [
          ...history,
          {
            id: 'live',
            role: 'assistant',
            timestamp: 1,
            source: 'transcript',
            blocks: [{ type: 'text', text }]
          }
        ],
        [...turnKeys, 'live'],
        completedByTurn,
        () => false
      )
    expect(project('Working').turns.size).toBe(0)
    expect(cleanupChecks).toBeGreaterThanOrEqual(count)
    cleanupChecks = 0
    expect(project('Still working').turns.size).toBe(0)
    expect(cleanupChecks).toBe(0)

    const first = rows[0]!
    const updated: NativeChatMessage = {
      ...first,
      blocks: first.blocks.map((block) =>
        block.type === 'tool-call' ? { ...block, state: 'failed' } : block
      )
    }
    expect(project('Working again', [updated, ...rows.slice(1)]).turns).toEqual(new Set(['0']))
  }
)

it.each([100, 1000])('bounds marker history at %i invisible reply boundaries', (count) => {
  const makeRow = (id: string, role: NativeChatMessage['role'], blocks: NativeChatBlock[]) =>
    nativeChatTurnFoldRow(
      { id, role, blocks, timestamp: 0, source: 'transcript' },
      't',
      undefined,
      true
    )
  const report = makeRow('report', 'assistant', [
    { type: 'text', text: 'Done.' },
    { type: 'tool-call', name: 'TaskStop', callId: 'stop', state: 'completed', input: {} }
  ])
  const replies = Array.from({ length: count }, (_, index) => [
    makeRow(`marker-${index}`, 'assistant', [{ type: 'text', text: 'NO_REPLY' }]),
    makeRow(`boundary-${index}`, 'system', [
      {
        type: 'text',
        text: AGENT_SESSION_REPLY_BOUNDARY_TEXT,
        providerFrame: {
          ...AGENT_SESSION_REPLY_BOUNDARY_FRAME,
          payload: { head: '', byteLength: 0, digest: '', truncated: false }
        }
      }
    ])
  ]).flat()
  let reads = 0
  const rows = [report, ...replies].map((row) => ({
    ...row,
    get botReply() {
      reads++
      return row.botReply
    }
  }))
  expect(nativeChatTurnAnswerRows(rows).has(0)).toBe(true)
  expect(reads).toBeLessThanOrEqual(2 * count + 2)
})
