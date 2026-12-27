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
    ['Run this:\n~~~bash\nnpm test\n~~~', 'Run this: npm test'],
    ['Run this:\n~~~bash\nnpm test', 'Run this: npm test'],
    ['~~~js\n`\n~~~\n`a`\n~~~js\n`\n~~~\n`b`', '` a ` b'],
    ['~~~ts\nconst a = 1\n~~~\nDone.', 'const a = 1 Done.'],
    ['~~~~ts\n~~~\nconst a = 1\n~~~~\nDone.', '~~~ const a = 1 Done.'],
    ['~~~md\n**bold** and *italic*\n~~~', '**bold** and *italic*'],
    [
      'Before:\n~~~js\nconst delimiter = "`"\n~~~\nAfter: `npm test`.',
      'Before: const delimiter = "`" After: npm test.'
    ],
    [
      '~~~md\n| 1 | 2 |\n| --- | --- |\n| **a** | **b** |\n~~~',
      '| 1 | 2 | | --- | --- | | **a** | **b** |'
    ],
    ['~~~md\n| ~~~ | x |\n~~~', '| ~~~ | x |'],
    [
      '| A | B |\n|---|---|\n| 1 | 2 |\nThen\n~~~bash\necho a | cat\n~~~',
      'A B 1 2 Then echo a | cat'
    ]
  ])('drops the fence language from the saved reply of %j', (reply, preview) => {
    expect(botChatPreviewText(savedReply(reply))).toBe(preview)
  })

  it.each([
    ['thanks~~~ nice ~~~ cool', 'thanks~~~ nice ~~~ cool'],
    ['~~deleted~~ text', 'deleted text'],
    ['`~~~bash npm test ~~~`', '~~~bash npm test ~~~'],
    ['prefix` ~~~bash npm test ~~~ `', 'prefix~~~bash npm test ~~~'],
    ['<https://x|try ~~~bash x ~~~>', 'try ~~~bash x ~~~'],
    ['`~~~bash npm test ~~~` then ~~~bash echo hi ~~~', '~~~bash npm test ~~~ then echo hi'],
    [
      '\\<!-- ~~~md | a | b | | --- | --- | | x | y | ~~~ -->',
      '<!-- | a | b | | --- | --- | | x | y | -->'
    ],
    ['~~~~^^', '~~~~^^']
  ])('preserves non-fence tildes in %j', (reply, preview) => {
    expect(botChatPreviewText(savedReply(reply))).toBe(preview)
  })

  it.each([
    [
      '| Mark | Use | |---|---| | ~~~py | opens | | ~~~ | closes |',
      'Mark Use ~~~py opens ~~~ closes'
    ],
    [
      '| A | B | |---|---| | use ~~~py here | `y` | | 1 | 2 | All **good**.',
      'A B use ~~~py here y 1 2 All good.'
    ],
    ['<!-- ~~~ts note -->\n| H | V |\n| --- | --- |\n| x | y |', 'H V x y'],
    [
      '[Docs](https://example.com "foo ~~~ts note")\n| H | V |\n| --- | --- |\n| x | y |',
      'Docs H V x y'
    ],
    ['| Check | Status |\n|---|---|\n| Build | Passed |', 'Check Status Build Passed'],
    [
      '| **Check** | [Logs](https://example.com) |\n|---|---|\n| `lint` | Passed |\n\nAll good.',
      'Check Logs lint Passed All good.'
    ]
  ])('keeps plain text when the saved reply starts with a table: %j', (reply, preview) => {
    expect(botChatPreviewText(savedReply(reply))).toBe(preview)
  })
})
