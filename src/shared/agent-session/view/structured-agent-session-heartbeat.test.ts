import { expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../journal/agent-session-journal-types'
import { projectStructuredItemsToNativeChat } from './structured-agent-session-projection'

function message(
  itemId: string,
  text: string,
  role: 'assistant' | 'user' = 'assistant',
  state: 'running' | 'completed' = 'completed'
): AgentJournalRenderItem {
  return {
    itemId,
    revision: 1,
    sequence: 1,
    observedAt: 0,
    body: { kind: 'message', role, state, blocks: [{ type: 'text', text }] }
  }
}

it('renders a Codex heartbeat update as Markdown and omits quiet results', () => {
  const rows = projectStructuredItemsToNativeChat([
    message(
      'notify',
      '<heartbeat>\n<automation_id>sample-monitor</automation_id><decision>NOTIFY</decision>' +
        '<message>**Done.** [Details](https://example.com/status)</message>\n</heartbeat>'
    ),
    message('bare', '<heartbeat>\n<automation_id>sample-monitor\nNOTIFY\n<message>Still here.'),
    message('quiet', '<automation_id>sample-monitor\nDONT_NOTIFY\nNothing changed.')
  ])
  expect(rows.map(({ id, blocks }) => ({ id, blocks }))).toEqual([
    {
      id: 'notify',
      blocks: [{ type: 'text', text: '**Done.** [Details](https://example.com/status)' }]
    },
    { id: 'bare', blocks: [{ type: 'text', text: 'Still here.' }] }
  ])
})

it('does not flash partial envelope tags and keeps unrelated transcript text', () => {
  const sample = '<automation_id>sample-monitor\nDONT_NOTIFY\nNothing changed.'
  const unknown = '<heartbeat>\n<automation_id>sample-monitor</automation_id><decision>OTHER'
  const indented = sample
    .split('\n')
    .map((line) => `    ${line}`)
    .join('\n')
  const fenced = ['```text', sample, '```'].join('\n')
  const rows = projectStructuredItemsToNativeChat([
    message('streaming', '<heartbeat>\n<automation_id>sample-monitor', 'assistant', 'running'),
    message(
      'unfinished',
      '<automation_id>sample-monitor\nNOTIFY\n<message>Partial',
      'assistant',
      'running'
    ),
    message('user', sample, 'user'),
    message('unknown', unknown),
    message('example', fenced),
    message('indented', indented)
  ])
  expect(rows.map(({ id, blocks }) => ({ id, blocks }))).toEqual([
    { id: 'user', blocks: [{ type: 'text', text: sample }] },
    { id: 'unknown', blocks: [{ type: 'text', text: unknown }] },
    { id: 'example', blocks: [{ type: 'text', text: fenced }] },
    { id: 'indented', blocks: [{ type: 'text', text: indented }] }
  ])
})

it('preserves Markdown code indentation within the notification and after it', () => {
  const rows = projectStructuredItemsToNativeChat([
    message(
      'notify',
      '<heartbeat>\n<automation_id>sample-monitor\nNOTIFY\n' +
        '<message>\n    alpha\n    beta\n</message>\n</heartbeat>\n\n    gamma'
    )
  ])
  expect(rows[0]?.blocks).toEqual([{ type: 'text', text: '    alpha\n    beta\n\n    gamma' }])
})
