import { describe, expect, it } from 'vitest'
import { markdownPlainLine, markdownPreviewText } from './markdown-plain-line'
import { botChatPreviewText } from '../bots/bot-chat-preview-text'
import { normalizeAgentStatusPayload } from '../agent-status/contracts/agent-status-types'
import { compactAgentStatusLine } from '../agent-status/presentation/agent-compact-status'
import { projectStructuredAgentSessionStatusSummary } from '../agent-session/view/structured-agent-session-projection'

describe('markdownPreviewText', () => {
  it.each([
    ['继续叫 **Free...', '继续叫 Free...'],
    ['这次**已经连接...', '这次已经连接...'],
    ['时间是 **12 月 12 日 15:55...', '时间是 12 月 12 日 15:55...'],
    ['**unclosed', 'unclosed'],
    ['__unclosed', 'unclosed'],
    ['~~unclosed', 'unclosed'],
    ['`unclosed', 'unclosed'],
    ['Cut here **...', 'Cut here ...'],
    ['名字叫**「小助手...', '名字叫「小助手...'],
    ['2**3; see __notes...', '2**3; see notes...'],
    ['2 ** 3 and 2*3*4; see ~~draft...', '2 ** 3 and 2*3*4; see draft...'],
    ['2 **3; see ~~draft...', '2 **3; see draft...'],
    [
      'user__id, snake_case, __dirname and __filename; see `more...',
      'user__id, snake_case, __dirname and __filename; see more...'
    ],
    ['glob **.log; see `.env...', 'glob **.log; see .env...'],
    ['Keep `**glob**` and \\*literal; see ~~more...', 'Keep **glob** and *literal; see more...']
  ])('drops an unclosed Markdown opener in %s', (message, expected) => {
    expect(markdownPreviewText(message)).toBe(expected)
  })

  it('drops an opener when the closing marker is beyond the preview scan limit', () => {
    const message = `**${'x'.repeat(80)}**`
    expect(markdownPreviewText(message, { maxLength: 1 })).toBe('x'.repeat(70))
  })

  it('strips bold, italic, code ticks, links, headings, lists and tables while preserving code contents', () => {
    expect(markdownPreviewText('**Ready** to review')).toBe('Ready to review')
    expect(markdownPreviewText('Ready\u2028to review')).toBe('Ready to review')
    expect(markdownPreviewText('__Ready__ and ***both*** with *italic* and _emphasis_')).toBe(
      'Ready and both with italic and emphasis'
    )
    expect(
      markdownPreviewText('Run `**glob**` and `user_id` via [PR #52661](https://orca.so)')
    ).toBe('Run **glob** and user_id via PR #52661')
    expect(
      markdownPreviewText(
        '## **Summary**\n- *First* item\n> **Note**\n| col | val |\n| --- | --- |'
      )
    ).toBe('Summary First item Note')
    expect(markdownPreviewText('```ts\nconst x = *ptr\n```\n**Done**')).toBe('const x = *ptr Done')
    expect(botChatPreviewText('***Ready*** — check *italic* and `**glob**`')).toBe(
      'Ready — check italic and **glob**'
    )
  })

  it('keeps globs, math, snake_case identifiers and tool output intact', () => {
    expect(markdownPlainLine('Deleted *.log and *.tmp')).toBe('Deleted *.log and *.tmp')
    expect(markdownPlainLine('rm *.log,*.tmp')).toBe('rm *.log,*.tmp')
    expect(markdownPlainLine('src/**/foo.ts and lib/**/bar.ts')).toBe(
      'src/**/foo.ts and lib/**/bar.ts'
    )
    expect(markdownPlainLine('2*3*4 for user_id and snake_case_name')).toBe(
      '2*3*4 for user_id and snake_case_name'
    )
    expect(markdownPreviewText('* main\n  feature', { isToolOutput: true })).toBe('* main feature')
  })

  it('keeps backslash-escaped characters, __dunder__ names, _segment_ paths and URLs intact', () => {
    expect(markdownPlainLine('Use \\*not italic\\* and \\*\\*not bold\\*\\*')).toBe(
      'Use *not italic* and **not bold**'
    )
    expect(markdownPlainLine('Use \\`not code\\`, \\_plain\\_ and \\\\*italic*')).toBe(
      'Use `not code`, _plain_ and \\italic'
    )
    expect(markdownPlainLine('\\# Not a heading and \\[literal\\](https://orca.so)')).toBe(
      '# Not a heading and [literal](https://orca.so)'
    )
    expect(markdownPlainLine('Keep `\\*literal\\*` and C:\\Users\\alice\\file.ts')).toBe(
      'Keep \\*literal\\* and C:\\Users\\alice\\file.ts'
    )
    expect(markdownPlainLine('Override __init__, __dunder__ and __dirname')).toBe(
      'Override __init__, __dunder__ and __dirname'
    )
    expect(markdownPlainLine('Override __dirname and __init__')).toBe(
      'Override __dirname and __init__'
    )
    expect(markdownPlainLine('Override __dirname and __Ready__')).toBe(
      'Override __dirname and Ready'
    )
    expect(markdownPlainLine('Edit src/**/foo.ts; **Ready**')).toBe('Edit src/**/foo.ts; Ready')
    expect(markdownPlainLine('Check **/foo.ts and **Ready**')).toBe('Check **/foo.ts and Ready')
    expect(markdownPlainLine('__bold phrase__ still strips')).toBe('bold phrase still strips')
    expect(
      markdownPlainLine('Edit src/__tests__/foo.ts, pkg/__init__.py and src/_private_/index.ts')
    ).toBe('Edit src/__tests__/foo.ts, pkg/__init__.py and src/_private_/index.ts')
    expect(
      markdownPlainLine(
        'See https://example.com/path/_foo_?a=1 and https://example.com/__init__/index.html'
      )
    ).toBe('See https://example.com/path/_foo_?a=1 and https://example.com/__init__/index.html')
    expect(
      markdownPlainLine(
        'Check **https://example.com/search?q=_foo_&b=1** and [wiki](https://en.wikipedia.org/wiki/Foo_(bar))'
      )
    ).toBe('Check https://example.com/search?q=_foo_&b=1 and wiki')
  })

  it('precomputes plain-text previews on status ingest and leaves tool output unstripped', () => {
    const prose = normalizeAgentStatusPayload({
      state: 'done',
      prompt: 'Review PR',
      lastAssistantMessage: '## **Ready** to review\n- Check *italic* and `user_id`'
    })
    expect(prose?.lastAssistantMessage).toBe(
      '## **Ready** to review\n- Check *italic* and `user_id`'
    )
    expect(prose?.lastAssistantMessagePreview).toBe('Ready to review Check italic and user_id')
    expect(
      compactAgentStatusLine({
        entry: { ...prose!, updatedAt: 1000 },
        state: 'done',
        presentation: {},
        now: 1000,
        labels: { stopping: 'Stopping…', monitoring: 'Monitoring' }
      })
    ).toBe('Ready to review Check italic and user_id')

    const toolOut = normalizeAgentStatusPayload({
      state: 'done',
      prompt: 'git branch',
      lastAssistantMessage: '* main',
      lastAssistantMessageIsToolOutput: true
    })
    expect(toolOut?.lastAssistantMessagePreview).toBe('* main')

    const projected = projectStructuredAgentSessionStatusSummary([
      {
        itemId: 'user-1',
        revision: 1,
        sequence: 1,
        observedAt: 1000,
        body: {
          kind: 'message',
          role: 'user',
          blocks: [{ type: 'text', text: 'Check status' }]
        }
      },
      {
        itemId: 'asst-1',
        revision: 1,
        sequence: 2,
        observedAt: 2000,
        body: {
          kind: 'message',
          role: 'assistant',
          blocks: [{ type: 'text', text: '## Summary\n- **Ready** with [docs](https://orca.so)' }]
        }
      }
    ])
    expect(projected.lastAssistantMessagePreview).toBe('Summary Ready with docs')
  })
})
