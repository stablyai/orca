import { describe, expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../../journal/agent-session-journal-types'
import {
  assistantReplyProse,
  nativeChatTurnReplyPreviews,
  projectAgentSessionConversationOutline
} from './agent-session-conversation-outline'

describe('assistantReplyProse', () => {
  it('leaves out code fenced with tildes, as with backticks', () => {
    const text = ['Run this:', '~~~sh', 'pnpm install', '~~~', 'Then restart.'].join('\n')

    expect(assistantReplyProse([{ type: 'text', text }])).toBe('Run this: Then restart.')
  })

  it('keeps a backtick block open across a tilde line inside it', () => {
    const text = ['Example:', '```md', '~~~', 'hidden code', '```', 'Then restart.'].join('\n')

    expect(assistantReplyProse([{ type: 'text', text }])).toBe('Example: Then restart.')
  })

  it('reads links and paired marks as words and keeps literal ones', () => {
    const text = [
      'Opened [#123](https://github.com/acme/app/pull/123) and *tested* it.',
      '- ~~Old~~ notes: `__init__.py`, ~/notes.md, src/**/*.ts',
      '- **Two',
      '  lines** in dist/*',
      '- and *.map'
    ].join('\n')

    expect(assistantReplyProse([{ type: 'text', text }])).toBe(
      'Opened #123 and tested it. Old notes: __init__.py, ~/notes.md, src/**/*.ts Two lines in dist/* and *.map'
    )
    expect(assistantReplyProse([{ type: 'text', text: `**${'a'.repeat(198)}\nb**` }])).toBe(
      `${'a'.repeat(198)} b`
    )
  })

  it('drops inline visual and webhook directive lines from the preview', () => {
    const text = [
      'Here is the breakdown:',
      '',
      '  ::orca-visual{file="latency.html" title="Latency"}',
      '::orca-webhook{hook="wh_0123456789abcdef"}',
      '',
      'P99 dropped by 40%.'
    ].join('\n')

    expect(assistantReplyProse([{ type: 'text', text }])).toBe(
      'Here is the breakdown: P99 dropped by 40%.'
    )
  })

  it('keeps inline directive mentions and over-indented lines as prose', () => {
    const inline = 'Use ::orca-visual{file="chart.html"} to embed a chart.'
    expect(assistantReplyProse([{ type: 'text', text: inline }])).toBe(inline)

    const indented = '    ::orca-visual{file="chart.html"}'
    expect(assistantReplyProse([{ type: 'text', text: indented }])).toBe(
      '::orca-visual{file="chart.html"}'
    )
  })
})

describe('nativeChatTurnReplyPreviews', () => {
  it('falls back to earlier turn prose when the last assistant messages are directive-only', () => {
    const previews = nativeChatTurnReplyPreviews(
      [
        { role: 'user', blocks: [{ type: 'text', text: 'Show latency' }] },
        { role: 'assistant', blocks: [{ type: 'text', text: 'P99 dropped by 40%.' }] },
        {
          role: 'assistant',
          blocks: [{ type: 'text', text: '::orca-visual{file="latency.html" title="Latency"}' }]
        },
        {
          role: 'assistant',
          blocks: [{ type: 'text', text: '::orca-webhook{hook="wh_0123456789abcdef"}' }]
        }
      ],
      ['turn-1', 'turn-1', 'turn-1', 'turn-1']
    )

    expect(previews.get('turn-1')).toBe('P99 dropped by 40%.')
  })
})

describe('projectAgentSessionConversationOutline', () => {
  it("lists what a person wrote, during a run too, and no automation's run", () => {
    const run = (trigger: 'scheduled' | 'manual') => ({
      origin: 'automation-run' as const,
      automationRun: {
        runId: trigger,
        automation: {
          id: 'a1',
          name: 'Morning check',
          enabled: true,
          nextRunAt: 0,
          updatedAt: 0,
          dtstart: 0,
          rrule: 'FREQ=DAILY',
          workspaceId: null
        },
        trigger,
        instructionsLength: 4
      }
    })
    const items = [
      { id: 'typed' },
      { id: 'scheduled', ...run('scheduled') },
      { id: 'joined-the-run' },
      { id: 'run-now', ...run('manual') }
    ].map(({ id, ...fields }, index): AgentJournalRenderItem => ({
      itemId: id,
      revision: 1,
      sequence: index + 1,
      observedAt: index + 1,
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: id }], ...fields }
    }))

    const listed = projectAgentSessionConversationOutline(items, [])
    expect(listed.map((entry) => entry.preview)).toEqual(['typed', 'joined-the-run'])
  })
})
