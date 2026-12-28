import { describe, expect, it } from 'vitest'
import {
  AGENT_STATUS_MAX_FIELD_LENGTH,
  normalizeOptionalField
} from '../../agent-status/contracts/agent-status-field-normalization'
import { botChatPreviewText } from './bot-chat-preview-text'

// The saved reply a chat row reads is the status field, which folds newlines into spaces.
const savedReply = (markdown: string): string =>
  normalizeOptionalField(markdown, AGENT_STATUS_MAX_FIELD_LENGTH) ?? ''

describe('botChatPreviewText', () => {
  it.each([
    ['Run this:\n```bash\nnpm test\n```', 'Run this: npm test'],
    ['Run this:\n```bash\nnpm test', 'Run this: npm test'],
    ['```ts\nconst a = 1\n```\nDone.', 'const a = 1 Done.'],
    ['~~~bash\necho **literal** | sort\n~~~\n**Done.**', 'echo **literal** | sort Done.']
  ])('drops the fence language from the saved reply of %j', (reply, preview) => {
    expect(botChatPreviewText(savedReply(reply))).toBe(preview)
  })

  it.each([
    ['| Check | Status |\n|---|---|\n| Build | Passed |', 'Check Status Build Passed'],
    [
      '| **Check** | [Logs](https://example.com) |\n|---|---|\n| `lint` | Passed |\n\nAll good.',
      'Check Logs lint Passed All good.'
    ],
    [
      '| Status |\n|---|\n| OK |\n\n<!-- literal ` -->\n| Marker | Meaning |\n|---|---|\n| ~~~ | `close` |\n~~~bash\necho hi\n~~~',
      'Status OK Marker Meaning ~~~ close echo hi'
    ]
  ])('keeps plain text when the saved reply starts with a table: %j', (reply, preview) => {
    expect(botChatPreviewText(savedReply(reply))).toBe(preview)
  })
})
