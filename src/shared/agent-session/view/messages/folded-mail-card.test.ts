import { describe, expect, it } from 'vitest'
import type {
  AgentMessageSender,
  AgentMessageSource,
  OrchestrationMailMessage
} from '../../journal/agent-session-message-source'
import {
  FOLDED_MAIL_ICON_LIMIT,
  foldedMailCard,
  foldedMailSenderLabel,
  isSelfNamedScriptSender,
  successfulWorkerMailReport
} from './folded-mail-card'

type TestMailEntry = {
  id: string
  from: string
  type: string
  subject: string
  body?: string
  payload?: string
}

function buildFoldedPayload(
  senders: readonly AgentMessageSender[],
  entries: readonly TestMailEntry[]
): { blocks: [{ type: 'text'; text: string }]; from: AgentMessageSource } {
  let text = `[Orca: ${entries.length} messages, oldest first; a later message from the same sender may supersede an earlier one.]`
  const messages: OrchestrationMailMessage[] = entries.map((entry) => {
    const header = `──── From: ${entry.from.toUpperCase()} (${entry.from}) (${entry.type}) ────`
    const subjectLine = `Subject: ${entry.subject}`
    const lines = [header, subjectLine]
    const offset = text.length + 2
    const subjectStart = offset + header.length + 1 + 'Subject: '.length
    const subjectRange: readonly [number, number] = [
      subjectStart,
      subjectStart + entry.subject.length
    ]
    let bodyRange: readonly [number, number] | undefined
    if (entry.body) {
      const bodyStart = offset + header.length + 1 + subjectLine.length + 1
      lines.push(entry.body)
      bodyRange = [bodyStart, bodyStart + entry.body.length]
    }
    let payloadRange: readonly [number, number] | undefined
    if (entry.payload) {
      const payloadStart = offset + lines.join('\n').length + 1 + 'Payload: '.length
      lines.push(`Payload: ${entry.payload}`)
      payloadRange = [payloadStart, payloadStart + entry.payload.length]
    }
    lines.push(`[Reply: orca orchestration reply --id ${entry.id} --body "..."]`)
    lines.push('─'.repeat(60))
    text = `${text}\n\n${lines.join('\n')}`
    return {
      messageId: entry.id,
      runId: 'run_1',
      from: entry.from,
      content: {
        subject: subjectRange,
        ...(bodyRange ? { body: bodyRange } : {}),
        ...(payloadRange ? { payload: payloadRange } : {})
      }
    }
  })
  return {
    blocks: [{ type: 'text', text }],
    from: {
      kind: 'agent',
      senders,
      orchestration: {
        message: 'mail-notice',
        mailbox: 'orca_session_id:11111111-1111-4111-8111-111111111111',
        dispatchId: null,
        messages
      }
    }
  }
}

function makeSender(
  address: string,
  name: string | null,
  extra: Partial<Pick<AgentMessageSender, 'agent' | 'bot' | 'host'>> = {}
): AgentMessageSender {
  return {
    party: {
      address,
      terminalHandle: address.startsWith('term_') ? address : null,
      orcaSessionId: null
    },
    name,
    ...extra
  }
}

it('extracts a complete report only from single successful worker mail', () => {
  const sender = makeSender('term_worker', 'Worker', { agent: 'codex' })
  const report = {
    id: 'm1',
    from: sender.party.address,
    type: 'worker_done',
    subject: 'Story ready',
    body: 'Here is the full story.',
    payload: '{"taskId":"t1","dispatchId":"d1","outcome":"succeeded"}'
  }
  const read = (entries: TestMailEntry[], shortened = false) => {
    const { blocks, from } = buildFoldedPayload([sender], entries)
    return successfulWorkerMailReport(blocks, from, shortened)
  }
  expect(read([report])).toEqual({
    taskId: 't1',
    dispatchId: 'd1',
    runId: 'run_1',
    from: 'term_worker',
    subject: 'Story ready',
    text: 'Here is the full story.'
  })
  expect(read([report], true)).toBeNull()
  expect(read([report, { ...report, id: 'm2', type: 'question' }])).toBeNull()
  expect(read([{ ...report, payload: report.payload.replace('succeeded', 'failed') }])).toBeNull()
})

describe('foldedMailCard', () => {
  it('returns null for a single orchestration message or non-mail source', () => {
    const single = buildFoldedPayload(
      [makeSender('term_alpha', 'Worker Alpha', { agent: 'claude' })],
      [{ id: 'm1', from: 'term_alpha', type: 'status', subject: 'Done' }]
    )
    expect(foldedMailCard(single.blocks, single.from)).toBeNull()
    expect(
      foldedMailCard(single.blocks, {
        kind: 'agent',
        senders: single.from.senders,
        orchestration: { message: 'task', runId: 'r1', taskId: 't1', dispatchId: 'd1' }
      })
    ).toBeNull()
  })

  it('derives distinct senders in arrival order and extracts types and subjects for a 3-sender burst', () => {
    const { blocks, from } = buildFoldedPayload(
      [
        makeSender('term_gamma', 'Worker Gamma', { agent: 'antigravity' }),
        makeSender('term_alpha', 'Worker Alpha', { agent: 'claude' }),
        makeSender('term_beta', 'Worker Beta', { agent: 'codex' })
      ],
      [
        { id: 'm1', from: 'term_alpha', type: 'status', subject: 'API migration complete' },
        { id: 'm2', from: 'term_beta', type: 'status', subject: 'Build cache warm' },
        {
          id: 'm3',
          from: 'term_gamma',
          type: 'question',
          subject: 'Should we freeze schema changes?'
        }
      ]
    )

    const model = foldedMailCard(blocks, from)
    expect(model).not.toBeNull()
    expect(model!.messageCount).toBe(3)
    expect(model!.singleSender).toBe(false)
    expect(model!.overflowSenderCount).toBe(0)
    expect(model!.shownSenders.map((s) => s.name)).toEqual([
      'Worker Alpha',
      'Worker Beta',
      'Worker Gamma'
    ])
    expect(model!.shownSenders.map((s) => s.agent)).toEqual(['claude', 'codex', 'antigravity'])
    expect(
      model!.items.map((i) => ({ from: i.sender.name, type: i.typeLabel, subject: i.subject }))
    ).toEqual([
      { from: 'Worker Alpha', type: 'status', subject: 'API migration complete' },
      { from: 'Worker Beta', type: 'status', subject: 'Build cache warm' },
      { from: 'Worker Gamma', type: 'question', subject: 'Should we freeze schema changes?' }
    ])
  })

  it('caps icons at 5 with +N overflow for a 9-sender burst of 11 messages and dedupes repeat senders', () => {
    const senders: AgentMessageSender[] = [
      makeSender('term_alpha', 'Worker Alpha', { agent: 'claude' }),
      makeSender('term_beta', 'Worker Beta', { agent: 'codex' }),
      makeSender('term_gamma', 'Worker Gamma', { agent: 'antigravity' }),
      makeSender('orca_session_id:22222222-2222-4222-8222-222222222222', 'Release Lead', {
        bot: true
      }),
      makeSender('qa-gate', null),
      makeSender('term_delta', 'Worker Delta', { agent: 'codex' }),
      makeSender('term_epsilon', 'Worker Epsilon', { agent: 'antigravity' }),
      makeSender('term_zeta', 'Worker Zeta', { agent: 'claude' }),
      makeSender('orca_session_id:33333333-3333-4333-8333-333333333333', 'Perf bot', { bot: true })
    ]
    const { blocks, from } = buildFoldedPayload(senders, [
      { id: 'm1', from: 'term_alpha', type: 'status', subject: 'API migration complete' },
      { id: 'm2', from: 'term_alpha', type: 'status', subject: 'Rollback script added' },
      {
        id: 'm3',
        from: 'term_beta',
        type: 'worker_done',
        subject: 'Build cache warm on Linux and Windows'
      },
      {
        id: 'm4',
        from: 'term_gamma',
        type: 'question',
        subject: 'Should we freeze schema changes?'
      },
      {
        id: 'm5',
        from: 'orca_session_id:22222222-2222-4222-8222-222222222222',
        type: 'status',
        subject: 'Release branch cut at 4 PM'
      },
      { id: 'm6', from: 'qa-gate', type: 'status', subject: 'local past its floor' },
      { id: 'm7', from: 'term_delta', type: 'status', subject: 'Docs links fixed' },
      { id: 'm8', from: 'term_epsilon', type: 'worker_done', subject: 'Flaky test quarantined' },
      { id: 'm9', from: 'term_zeta', type: 'escalation', subject: 'Stopped without reporting' },
      { id: 'm10', from: 'term_beta', type: 'status', subject: 'Perf scan clean' },
      {
        id: 'm11',
        from: 'orca_session_id:33333333-3333-4333-8333-333333333333',
        type: 'status',
        subject: 'Main is green again'
      }
    ])

    const model = foldedMailCard(blocks, from)!
    expect(model.messageCount).toBe(11)
    expect(model.senders).toHaveLength(9)
    expect(model.shownSenders).toHaveLength(FOLDED_MAIL_ICON_LIMIT)
    expect(model.overflowSenderCount).toBe(4)
    expect(model.shownSenders.map((s) => foldedMailSenderLabel(s, s.name, 'an agent'))).toEqual([
      'Worker Alpha',
      'Worker Beta',
      'Worker Gamma',
      'Release Lead',
      'qa-gate'
    ])
    expect(model.items).toHaveLength(11)
    expect(model.items[2]!.typeLabel).toBe('done')
    expect(model.items[5]!.sender.party.address).toBe('qa-gate')
    expect(model.items[8]!.typeLabel).toBe('escalation')
  })

  it('derives single-sender first subject and remaining count for 3 messages from one sender', () => {
    const { blocks, from } = buildFoldedPayload(
      [makeSender('term_beta', 'Worker Beta', { agent: 'codex' })],
      [
        {
          id: 'm1',
          from: 'term_beta',
          type: 'status',
          subject: 'Build cache warm',
          body: 'Cache hit rate 94%.'
        },
        { id: 'm2', from: 'term_beta', type: 'status', subject: 'Signing keys rotated' },
        { id: 'm3', from: 'term_beta', type: 'worker_done', subject: 'Release build ready' }
      ]
    )

    const model = foldedMailCard(blocks, from)!
    expect(model.singleSender).toBe(true)
    expect(model.messageCount).toBe(3)
    expect(model.firstSubject).toBe('Build cache warm')
    expect(model.moreMessageCount).toBe(2)
    expect(model.items[0]!.body).toBe('Cache hit rate 94%.')
    expect(model.items[2]!.typeLabel).toBe('done')
  })

  it('identifies self-named script senders and excludes Orca-minted or bot/agent addresses', () => {
    const script = makeSender('qa-gate', null)
    expect(isSelfNamedScriptSender(script)).toBe(true)
    expect(foldedMailSenderLabel(script, null, 'an agent')).toBe('qa-gate')

    expect(isSelfNamedScriptSender(makeSender('term_abc', null))).toBe(false)
    expect(isSelfNamedScriptSender(makeSender('structworker_1', null))).toBe(false)
    expect(isSelfNamedScriptSender(makeSender('dispatch:d1', null))).toBe(false)
    expect(isSelfNamedScriptSender(makeSender('run:r1', null))).toBe(false)
    expect(isSelfNamedScriptSender(makeSender('qa-gate', 'qa-gate', { agent: 'claude' }))).toBe(
      false
    )
    expect(isSelfNamedScriptSender(makeSender('qa-gate', 'Bot', { bot: true }))).toBe(false)
    expect(foldedMailSenderLabel(makeSender('term_abc', null), null, 'an agent')).toBe('an agent')
  })

  it('handles pointer-only folded batches with no content ranges', () => {
    const from: AgentMessageSource = {
      kind: 'agent',
      senders: [
        makeSender('term_a', 'Worker A', { agent: 'claude' }),
        makeSender('term_b', 'Worker B', { agent: 'codex' })
      ],
      orchestration: {
        message: 'mail-notice',
        mailbox: 'orca_session_id:11111111-1111-4111-8111-111111111111',
        dispatchId: null,
        messages: [
          { messageId: 'm1', runId: 'r1', from: 'term_a' },
          { messageId: 'm2', runId: 'r1', from: 'term_b' }
        ]
      }
    }
    const model = foldedMailCard(
      [
        {
          type: 'text',
          text: 'You have 2 orchestration messages (m1, m2). Run `orca orchestration check`.'
        }
      ],
      from
    )!
    expect(model.messageCount).toBe(2)
    expect(model.hasSubjects).toBe(false)
    expect(model.shownSenders.map((s) => s.name)).toEqual(['Worker A', 'Worker B'])
  })
})
