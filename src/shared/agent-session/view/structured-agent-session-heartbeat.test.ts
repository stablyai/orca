import { expect, it } from 'vitest'
import { agentJournalItemKey } from '../journal/agent-session-journal-item-key'
import type { AgentJournalRenderItem } from '../journal/agent-session-journal-types'
import { projectStructuredItemsToNativeChat } from './structured-agent-session-projection'

let ordinal = 0
function codexKey(): string {
  return agentJournalItemKey({
    provider: 'codex',
    threadId: 'thread-1',
    turnId: 'turn-1',
    ordinal: ++ordinal
  })
}

function message(
  itemId: string,
  text: string,
  role: 'assistant' | 'user' = 'assistant',
  extra?: Partial<AgentJournalRenderItem>
): AgentJournalRenderItem {
  return {
    itemId,
    revision: 1,
    sequence: 1,
    observedAt: 0,
    ...extra,
    body: { kind: 'message', role, blocks: [{ type: 'text', text }] }
  }
}

it('renders a Codex heartbeat update as Markdown and omits quiet results', () => {
  const notifyId = codexKey()
  const bareId = agentJournalItemKey({
    provider: 'legacy',
    agent: 'codex',
    sessionId: 'sess-1',
    recordId: 'rec-bare'
  })
  const relayId = agentJournalItemKey({
    provider: 'orca',
    clientMessageId: 'codex-item:thread-1:relay:r1:1:msg-1'
  })
  const rows = projectStructuredItemsToNativeChat([
    message(
      notifyId,
      '<heartbeat>\n<automation_id>sample-monitor</automation_id><decision>NOTIFY</decision>' +
        '<message>**Done.** [Details](https://example.com/status)</message>\n</heartbeat>'
    ),
    message(bareId, '<heartbeat>\n<automation_id>sample-monitor\nNOTIFY\n<message>Still here.'),
    message(codexKey(), '<automation_id>sample-monitor\nDONT_NOTIFY\nNothing changed.'),
    message(relayId, '<automation_id>sample-monitor\nNOTIFY\n<message>Relay update.')
  ])
  expect(rows.map(({ id, blocks }) => ({ id, blocks }))).toEqual([
    {
      id: notifyId,
      blocks: [{ type: 'text', text: '**Done.** [Details](https://example.com/status)' }]
    },
    { id: bareId, blocks: [{ type: 'text', text: 'Still here.' }] },
    { id: relayId, blocks: [{ type: 'text', text: 'Relay update.' }] }
  ])
})

it('keeps unrelated Codex transcript text untouched', () => {
  const sample = '<automation_id>sample-monitor\nDONT_NOTIFY\nNothing changed.'
  const unknown = '<heartbeat>\n<automation_id>sample-monitor</automation_id><decision>OTHER'
  const indented = sample
    .split('\n')
    .map((line) => `    ${line}`)
    .join('\n')
  const fenced = ['```text', sample, '```'].join('\n')
  const userId = codexKey()
  const unknownId = codexKey()
  const fencedId = codexKey()
  const indentedId = codexKey()
  const rows = projectStructuredItemsToNativeChat([
    message(userId, sample, 'user'),
    message(unknownId, unknown),
    message(fencedId, fenced),
    message(indentedId, indented)
  ])
  expect(rows.map(({ id, blocks }) => ({ id, blocks }))).toEqual([
    { id: userId, blocks: [{ type: 'text', text: sample }] },
    { id: unknownId, blocks: [{ type: 'text', text: unknown }] },
    { id: fencedId, blocks: [{ type: 'text', text: fenced }] },
    { id: indentedId, blocks: [{ type: 'text', text: indented }] }
  ])
})

it('leaves non-Codex, unkeyed, special-presentation, and subagent assistant items untouched', () => {
  const quiet = '<automation_id>sample-monitor\nDONT_NOTIFY\nNothing changed.'
  const notify =
    '<heartbeat>\n<automation_id>sample-monitor</automation_id><decision>NOTIFY</decision>' +
    '<message>Hi</message>\n</heartbeat>'
  const claudeQuiet = agentJournalItemKey({ provider: 'claude', sessionId: 's', uuid: 'u1' })
  const antigravityNotify = agentJournalItemKey({
    provider: 'legacy',
    agent: 'antigravity',
    sessionId: 's',
    recordId: 'r1'
  })
  const orcaSynthetic = agentJournalItemKey({ provider: 'orca', clientMessageId: 'msg-1' })
  const unkeyed = 'plain-id'
  const codexSubagent = codexKey()
  const codexPresentation = codexKey()
  const rows = projectStructuredItemsToNativeChat([
    message(claudeQuiet, quiet),
    message(antigravityNotify, notify),
    message(orcaSynthetic, notify),
    message(unkeyed, quiet),
    message(codexSubagent, quiet, 'assistant', { agentId: 'child-1' }),
    {
      ...message(codexPresentation, quiet),
      body: {
        kind: 'message',
        role: 'assistant',
        blocks: [{ type: 'text', text: quiet, presentation: 'notice' }]
      }
    }
  ])
  expect(rows.map(({ id, blocks }) => ({ id, blocks }))).toEqual([
    { id: claudeQuiet, blocks: [{ type: 'text', text: quiet }] },
    { id: antigravityNotify, blocks: [{ type: 'text', text: notify }] },
    { id: orcaSynthetic, blocks: [{ type: 'text', text: notify }] },
    { id: unkeyed, blocks: [{ type: 'text', text: quiet }] },
    { id: codexSubagent, blocks: [{ type: 'text', text: quiet }] },
    { id: codexPresentation, blocks: [{ type: 'text', text: quiet, presentation: 'notice' }] }
  ])
})

it('preserves Markdown code indentation within the notification and after it', () => {
  const rows = projectStructuredItemsToNativeChat([
    message(
      codexKey(),
      '<heartbeat>\n<automation_id>sample-monitor\nNOTIFY\n' +
        '<message>\n    alpha\n    beta\n</message>\n</heartbeat>\n\n    gamma'
    )
  ])
  expect(rows[0]?.blocks).toEqual([{ type: 'text', text: '    alpha\n    beta\n\n    gamma' }])
})
