import { describe, expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../../agent-session/journal/agent-session-journal-types'
import { agentJournalItemKey } from '../../agent-session/journal/agent-session-journal-item-key'
import { acpCompanionDiffKey } from './native-chat-companion-diff'
import { extractJournalEditedFiles } from './native-chat-session-edited-files'

function makeItem(
  itemId: string,
  observedAt: number,
  body: AgentJournalRenderItem['body']
): Pick<AgentJournalRenderItem, 'itemId' | 'observedAt' | 'body'> {
  return { itemId, observedAt, body }
}

describe('extractJournalEditedFiles', () => {
  it('extracts landed edits across Claude, Codex, Antigravity/ACP, and diff rows while ignoring reads and failed/running calls', () => {
    const items = [
      // Read-only tool should be ignored.
      makeItem('item-read', 1000, {
        kind: 'tool-call',
        name: 'Read',
        input: { file_path: 'src/ignored.ts' },
        state: 'completed'
      }),
      // Claude Edit completed.
      makeItem('item-claude-edit', 2000, {
        kind: 'tool-call',
        name: 'Edit',
        input: {
          file_path: '/repo/src/auth/session.ts',
          old_string: 'const a = 1',
          new_string: 'const a = 2'
        },
        state: 'completed'
      }),
      // Failed Write must not count.
      makeItem('item-failed-write', 2500, {
        kind: 'tool-call',
        name: 'Write',
        input: { file_path: '/repo/src/failed.ts', content: 'nope' },
        state: 'failed'
      }),
      // Running Edit must not count.
      makeItem('item-running-edit', 2600, {
        kind: 'tool-call',
        name: 'Edit',
        input: {
          file_path: '/repo/src/in-progress.ts',
          old_string: 'x',
          new_string: 'y'
        },
        state: 'running'
      }),
      // Antigravity direct edit_file completed.
      makeItem('item-agy-edit', 3000, {
        kind: 'tool-call',
        name: 'edit_file',
        input: { file_path: '/repo/src/sidebar/badge.tsx' },
        state: 'completed'
      }),
      // Codex multi-file diff item with explicit paths.
      makeItem('item-codex-diff', 4000, {
        kind: 'diff',
        path: '2 files',
        paths: ['src/store/slice.ts', 'src/store/actions.ts'],
        patch: {
          head: '',
          byteLength: 0,
          digest: '0'.repeat(64),
          truncated: false
        }
      }),
      // Later edit to same file updates editedAt to newest timestamp.
      makeItem('item-claude-edit-2', 5000, {
        kind: 'tool-call',
        name: 'Edit',
        input: {
          file_path: '/repo/src/auth/session.ts',
          old_string: 'const a = 2',
          new_string: 'const a = 3'
        },
        state: 'completed'
      })
    ]

    const result = extractJournalEditedFiles(items)

    expect(result).toEqual([
      { path: '/repo/src/auth/session.ts', editedAt: 5000 },
      { path: 'src/store/actions.ts', editedAt: 4000 },
      { path: 'src/store/slice.ts', editedAt: 4000 },
      { path: '/repo/src/sidebar/badge.tsx', editedAt: 3000 }
    ])
  })

  it('skips ACP companion diff items whose owning tool call did not complete', () => {
    const failedCallId = 'call-rejected-1'
    const completedCallId = 'call-ok-2'
    const encodedRejected = agentJournalItemKey({
      provider: 'legacy',
      agent: 'antigravity',
      sessionId: 'sess-1',
      recordId: `item:p:antigravity:${encodeURIComponent(acpCompanionDiffKey(failedCallId, 'src/rejected.ts'))}`
    })
    const encodedCompleted = agentJournalItemKey({
      provider: 'legacy',
      agent: 'antigravity',
      sessionId: 'sess-1',
      recordId: `item:p:antigravity:${encodeURIComponent(acpCompanionDiffKey(completedCallId, 'src/landed.ts'))}`
    })

    const result = extractJournalEditedFiles([
      makeItem('tool-1', 1000, {
        kind: 'tool-call',
        name: 'edit_file',
        callId: failedCallId,
        input: { file_path: 'src/rejected.ts' },
        state: 'failed'
      }),
      makeItem(encodedRejected, 1001, {
        kind: 'diff',
        path: 'src/rejected.ts',
        patch: {
          head: '@@ -1 +1 @@\n-a\n+b',
          byteLength: 18,
          digest: '1'.repeat(64),
          truncated: false
        }
      }),
      makeItem('tool-2', 2000, {
        kind: 'tool-call',
        name: 'edit_file',
        callId: completedCallId,
        input: { file_path: 'src/landed.ts' },
        state: 'completed'
      }),
      makeItem(encodedCompleted, 2001, {
        kind: 'diff',
        path: 'src/landed.ts',
        patch: {
          head: '@@ -1 +1 @@\n-a\n+b',
          byteLength: 18,
          digest: '2'.repeat(64),
          truncated: false
        }
      })
    ])

    expect(result).toEqual([{ path: 'src/landed.ts', editedAt: 2001 }])
  })
})
