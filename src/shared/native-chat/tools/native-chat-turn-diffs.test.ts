import { expect, it } from 'vitest'
import type { NativeChatMessage } from '../native-chat-types'
import { nativeChatTurnDiffPatches, nativeChatTurnDiffs } from './native-chat-turn-diffs'

// An opened file with nothing in it would read as unchanged.
it('says that the diff was cut for the files after the cut too', () => {
  const output =
    'diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-old\n+new\n… (99999 bytes)'
  const message: NativeChatMessage = {
    id: 'edit',
    role: 'assistant',
    source: 'transcript',
    timestamp: 1,
    blocks: [
      {
        type: 'tool-call',
        name: 'Diff',
        input: { path: '3 files', paths: ['a.ts', 'b.ts', 'c.ts'] }
      },
      { type: 'tool-result', output }
    ]
  }
  const files = nativeChatTurnDiffs([message], ['turn']).get('turn')?.files ?? []
  const shown = files.flatMap((file) =>
    nativeChatTurnDiffPatches(file).map(({ patch }) => [
      patch.path,
      patch.lines.length,
      patch.truncated
    ])
  )
  expect(shown).toEqual([
    ['a.ts', 2, true],
    ['b.ts', 0, true],
    ['c.ts', 0, true]
  ])
})
