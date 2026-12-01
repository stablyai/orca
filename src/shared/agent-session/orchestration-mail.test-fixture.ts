import { createOrcaSessionId, formatOrcaSessionAddress } from './identity/orca-session-address'
import type { NativeChatMessage } from '../native-chat/native-chat-types'
import type { AgentMessageSource } from './journal/agent-session-message-source'

// Recorded current mail envelope keeps browser fixtures independent of server imports.
export function orchestrationMailFixture({
  body = 'The result is ready.'
}: { body?: string } = {}): NativeChatMessage & { from: AgentMessageSource } {
  const text = `──── From: TERM_WORKER (term_worker) (question) ────
Subject: Review complete
${body}
[Reply: orca orchestration reply --id msg_review --body "..."]
────────────────────────────────────────────────────────────`
  const content = { subject: [62, 77] as const, body: [78, 78 + body.length] as const }
  return {
    id: 'msg_review',
    role: 'user',
    source: 'transcript',
    timestamp: 1,
    blocks: [{ type: 'text', text }],
    from: {
      kind: 'agent',
      senders: [
        {
          name: 'Review worker',
          agent: 'codex',
          relation: 'worker',
          party: { address: 'term_worker', terminalHandle: 'term_worker', orcaSessionId: null }
        }
      ],
      orchestration: {
        message: 'mail-notice',
        mailbox: 'run:run_review',
        dispatchId: null,
        messages: [{ messageId: 'msg_review', runId: 'run_review', from: 'term_worker', content }]
      }
    }
  }
}

export function foldedWorkerMailFixture(): NativeChatMessage & { from: AgentMessageSource } {
  const message = orchestrationMailFixture()
  const orcaSessionId = createOrcaSessionId(() => '67ce3f7e-0667-41d0-a430-d76829413016')
  const address = formatOrcaSessionAddress(orcaSessionId)
  const sender = {
    ...message.from.senders[0]!,
    party: { address, orcaSessionId, terminalHandle: null }
  }
  return {
    ...message,
    from: {
      kind: 'agent',
      senders: [sender],
      orchestration: {
        message: 'mail-notice',
        mailbox: 'run:run_review',
        dispatchId: null,
        messages: [
          { messageId: 'review-update-1', runId: 'run_review', from: address },
          { messageId: 'review-update-2', runId: 'run_review', from: address }
        ]
      }
    }
  }
}
