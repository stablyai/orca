import { expect, it } from 'vitest'
import type { NativeChatMessage } from '../../native-chat-types'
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
