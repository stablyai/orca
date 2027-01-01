import { expect, it } from 'vitest'
import { projectStructuredItemsToNativeChat } from '../../agent-session/view/structured-agent-session-projection'
import { nativeChatCommandOutputPreview } from './native-chat-tool-output'

function preview(output: { head: string; truncated: boolean }) {
  const [message] = projectStructuredItemsToNativeChat([
    {
      itemId: 'call',
      sequence: 1,
      revision: 1,
      observedAt: 1,
      turnScope: { kind: 'thread' },
      body: {
        kind: 'tool-call',
        name: 'Bash',
        input: { command: 'pnpm test' },
        callId: 'call',
        state: 'completed',
        output: { byteLength: 90_000, digest: 'd', ...output }
      }
    }
  ])
  const result = message?.blocks.find((block) => block.type === 'tool-result')
  return nativeChatCommandOutputPreview(result?.output ?? '')
}

// A slice from the middle would pass for the command's last words.
it("shows a command's end only when its end is here", () => {
  const head = `first line\n${'x'.repeat(16_000)}\nlast line`

  const whole = preview({ head, truncated: false })
  expect(whole.atEnd).toBe(true)
  expect(whole.text.endsWith('\nlast line')).toBe(true)

  const cut = preview({ head, truncated: true })
  expect(cut.atEnd).toBe(false)
  expect(cut.text.startsWith('first line\n')).toBe(true)
})

it('opens an imported, journal-cut command output at its start', () => {
  // Why: Resume in New Chat imports keep the head and end with the journal truncation marker.
  const output = `first line\n${'x'.repeat(16_000)}\n[Orca: output truncated \u2014 22824 bytes total, digest 5f4e6b245209]`

  const cut = nativeChatCommandOutputPreview(output)
  expect(cut.atEnd).toBe(false)
  expect(cut.text.startsWith('first line\n')).toBe(true)
})
