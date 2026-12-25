import { describe, expect, it } from 'vitest'
import { subagentMessageText } from './native-chat-subagent-entry-detail'

describe('subagentMessageText fenced code', () => {
  it('keeps inner fence lines literal and does not close on a four-space indented delimiter', () => {
    expect(
      subagentMessageText(
        ['Before', '````markdown', '```ts', 'const x = 1', '```', '````', 'After'].join('\n')
      )
    ).toBe(['Before', '', '```ts', 'const x = 1', '```', '', 'After'].join('\n'))
    expect(
      subagentMessageText(
        ['Before', '```bash', '    ```', 'echo **hi**', '```', 'After'].join('\n')
      )
    ).toBe(['Before', '', '    ```', 'echo **hi**', '', 'After'].join('\n'))
    expect(subagentMessageText(['~~~bash', '```', 'echo hi', '~~~'].join('\n'))).toBe(
      ['```', 'echo hi'].join('\n')
    )
  })
})
