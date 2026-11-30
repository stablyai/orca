import { describe, expect, it } from 'vitest'
import { markdownPlainLine, markdownPreviewText } from './markdown-plain-line'
import { botChatPreviewText } from '../bots/bot-chat-preview-text'
import { normalizeAgentStatusPayload } from '../agent-status/contracts/agent-status-types'
import { compactAgentStatusLine } from '../agent-status/presentation/agent-compact-status'
import { projectStructuredAgentSessionStatusSummary } from '../agent-session/view/structured-agent-session-projection'

describe('markdownPreviewText', () => {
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
