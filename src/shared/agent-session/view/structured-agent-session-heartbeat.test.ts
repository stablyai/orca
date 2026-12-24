import { expect, it } from 'vitest'
import { agentJournalItemKey } from '../journal/agent-session-journal-item-key'
import type { AgentJournalRenderItem } from '../journal/agent-session-journal-types'
import { rootAssistantProse } from '../requests/structured-agent-session-assistant-prose'
import { withoutPendingCodexAutomationCard } from './messages/codex-automation-cards'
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

const card = '\uE200genui\uE202{"display_automation":{"automation_id":"Automation_example"}}\uE201'

it('hides complete Codex automation cards in replies but keeps literal examples and partial cards', () => {
  const partial = card.slice(0, -1)
  const example = ['~~~text', card, '', '```', '~~~', `\`${card}\``].join('\n')
  const user = codexKey()
  const other = agentJournalItemKey({ provider: 'claude', sessionId: 's', uuid: 'u' })
  const rows = projectStructuredItemsToNativeChat([
    message(codexKey(), `Reminder scheduled.\n${card}`),
    message(codexKey(), `${example}\n  ${card}  \n${partial}`),
    message(codexKey(), card),
    message(user, card, 'user'),
    message(other, card)
  ])
  expect(rows.slice(-2).map((row) => row.id)).toEqual([user, other])
  expect(rows.map((row) => row.blocks)).toEqual([
    [{ type: 'text', text: 'Reminder scheduled.' }],
    [{ type: 'text', text: `${example}\n${partial}` }],
    [{ type: 'text', text: card }],
    [{ type: 'text', text: card }]
  ])
})

it('keeps cards anywhere in an indented code block, but not in indented prose', () => {
  const shown = (text: string) =>
    projectStructuredItemsToNativeChat([message(codexKey(), text)]).map((row) => row.blocks)
  for (const text of [
    `    const x = ${card}`,
    `Example:\n\n    const x = ${card}\n    use(x)\n\nDone.`,
    `Example:\r\n\r\n\tconst x = ${card}`,
    `- Item\n\nExample:\n\n    const x = ${card}`
  ]) {
    expect(shown(text)).toEqual([[{ type: 'text', text }]])
  }
  for (const prose of [
    'Done:\n    see ',
    '1. Task\n\n    see ',
    '1. Task\n\n   ~~~sh\n   a\n\n\tb\n   ~~~\n\n    see ',
    '- Task\n    - see ',
    '[^1]: Note\n\n    see '
  ]) {
    expect(shown(prose + card)).toEqual([[{ type: 'text', text: prose }]])
  }
  expect(shown(`Example:\n\n    const x = ${card}\n\nDone.\n${card}`)).toEqual([
    [{ type: 'text', text: `Example:\n\n    const x = ${card}\n\nDone.` }]
  ])
})

it('drops cards from every text block of a reply and from its preview prose', () => {
  const reply: AgentJournalRenderItem = {
    ...message(codexKey(), ''),
    body: {
      kind: 'message',
      role: 'assistant',
      blocks: [
        { type: 'text', text: `Scheduled.\n${card}` },
        { type: 'text', text: card },
        { type: 'text', text: 'Anything else?' }
      ]
    }
  }
  expect(projectStructuredItemsToNativeChat([reply])[0]?.blocks).toEqual([
    { type: 'text', text: 'Scheduled.' },
    { type: 'text', text: 'Anything else?' }
  ])
  expect(rootAssistantProse(reply)).toBe('Scheduled.\nAnything else?')
  expect(rootAssistantProse(message(codexKey(), card))).toBe('')
})

it('holds a card at every length while it streams, but not literal code or other controls', () => {
  for (let length = 1; length < card.length; length += 1) {
    expect(withoutPendingCodexAutomationCard(`Done.\n${card.slice(0, length)}`)).toBe('Done.\n')
  }
  for (const text of [
    `~~~text\n${card.slice(0, -1)}`,
    `Example:\n\n    const x = ${card.slice(0, -1)}`,
    '\uE200genui\uE202{"chart":',
    `${card.slice(0, -1)}\nMore words`,
    `${card} More words`
  ]) {
    expect(withoutPendingCodexAutomationCard(text)).toBe(text)
  }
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
