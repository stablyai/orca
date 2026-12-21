import { describe, expect, it } from 'vitest'
import type {
  AgentMessageSource,
  OrchestrationMailMessage
} from '../../journal/agent-session-message-source'
import { agentMessageTranscriptText } from './agent-message-display-text'
import { foldedMailCard } from './folded-mail-card'
import { orchestrationMailDisplayText } from './orchestration-mail-display-text'
import { withoutInternalMailPayloads } from './strip-internal-mail-payloads'

const FROM = 'term_scout'
const AGENT_REQUEST =
  '{"botRequest":{"from":"Scout","for":"Test Person","kind":"question: answer it"}}'
const JSON_BODY = 'Please answer.\n\n```json\n{"example":true,"taskId":"user-doc-example"}\n```'

// The stored banner shape: header, subject, body, [Payload: …], reply hint, separator.
function banner(
  id: string,
  payload: string,
  options: { body?: string; notes?: string } = {}
): { text: string; mail: OrchestrationMailMessage } {
  const bodyText = options.body ?? 'Please answer.'
  const lines = [
    `──── From: ${FROM.toUpperCase()} (${FROM}) (question) ────`,
    'Subject: Where is the guide',
    bodyText,
    `[Payload: ${payload}]`,
    `[Reply: orca orchestration reply --id ${id} --body '...']`,
    '─'.repeat(60)
  ]
  const text = options.notes ? `${lines.join('\n')}\n\n${options.notes}` : lines.join('\n')
  const range = (value: string, fromIndex = 0): readonly [number, number] => {
    const start = text.indexOf(value, fromIndex)
    return [start, start + value.length]
  }
  const subject = range('Where is the guide')
  const body = range(bodyText, subject[1])
  const payloadRange = range(payload, body[1])
  return {
    text,
    mail: {
      messageId: id,
      runId: 'run_1',
      from: FROM,
      content: { subject, body, payload: payloadRange }
    }
  }
}

function single(payload: string, body?: string): string | undefined {
  const { text, mail } = banner('msg_aaaaaaaaaaaa', payload, { body })
  return orchestrationMailDisplayText(text, mail, false)
}

function foldedBatch(payload: string, withContent = true) {
  const first = banner('msg_aaaaaaaaaaaa', payload)
  const second = banner('msg_bbbbbbbbbbbb', payload)
  const prefix = '[Orca: 2 messages, oldest first.]\n\n'
  const offset = prefix.length + first.text.length + 2
  const shiftBy = (
    by: number,
    mail: OrchestrationMailMessage
  ): OrchestrationMailMessage['content'] => {
    const content = mail.content!
    const move = ([start, end]: readonly [number, number]): readonly [number, number] => [
      start + by,
      end + by
    ]
    return {
      subject: move(content.subject),
      body: move(content.body!),
      payload: move(content.payload!)
    }
  }
  const from: AgentMessageSource = {
    kind: 'agent',
    senders: [],
    orchestration: {
      message: 'mail-notice',
      mailbox: 'orca_session_id:11111111-1111-4111-8111-111111111111',
      dispatchId: null,
      messages: [
        withContent
          ? { ...first.mail, content: shiftBy(prefix.length, first.mail) }
          : { messageId: first.mail.messageId, runId: first.mail.runId, from: first.mail.from },
        withContent
          ? { ...second.mail, content: shiftBy(offset, second.mail) }
          : { messageId: second.mail.messageId, runId: second.mail.runId, from: second.mail.from }
      ]
    }
  }
  const text = `${prefix}${first.text}\n\n${second.text}\n\n[Agent mail. Report progress only if needed.]\n[Orca: your final message stays in Orca.]`
  return { text, from }
}

function folded(payload: string): string {
  const { text, from } = foldedBatch(payload)
  return foldedMailCard([{ type: 'text', text }], from)!.items[1]!.body
}

const fenced = (payload: string): string => `\`\`\`\n${payload}\n\`\`\``

describe('mail payload on a message card', () => {
  it('hides Orca internal control payloads while keeping custom payloads, malformed non-truncated JSON, and body JSON code blocks', () => {
    const internalPayloads = [
      AGENT_REQUEST,
      '{"taskId":"task_1","dispatchId":"disp_1","outcome":"succeeded"}',
      '{"botAnswer":{"from":"Scout","answers":"ok"},"requestId":"msg_1"}',
      '{"botItems":[{"uid":"item-1","number":1,"eventId":1,"kind":"created"}]}',
      '{"approval":{"approvalId":"apr_1","state":"open"}}',
      '{"sideChatHandover":"chat_1","botId":"bot_1"}',
      '{"_orcaLifecycleRejection":{"code":"bad","reason":"no"}}',
      '{"orchestration":{"message":"task"}}',
      '{"status":"accepted","outcome":"succeeded","reportId":"obs_1"}',
      '{"requestId":"turn_1","sessionId":"sess_1"}',
      '{\n  "taskId": "task_pretty"\n}'
    ]
    for (const payload of internalPayloads) {
      expect(single(payload)).toBe('Where is the guide\n\nPlease answer.')
      expect(folded(payload)).toBe('Please answer.')
    }

    const custom = '{"note":"keep me","files":["a.ts"]}'
    const notJson = '{"botRequest":{"from":"Scout"'
    expect([single(custom), single(notJson)]).toEqual([
      `Where is the guide\n\nPlease answer.\n\n${fenced(custom)}`,
      `Where is the guide\n\nPlease answer.\n\n${fenced(notJson)}`
    ])
    expect(single(AGENT_REQUEST, JSON_BODY)).toBe(`Where is the guide\n\n${JSON_BODY}`)
  })

  it('hides truncated Orca internal payload prefixes on shortened cards', () => {
    const { text, mail } = banner('msg_aaaaaaaaaaaa', AGENT_REQUEST)
    const cut = `${text.slice(0, mail.content!.payload![0] + 30)}…`
    expect(orchestrationMailDisplayText(cut, mail, true)).toBe(
      'Where is the guide\n\nPlease answer.\n\n…'
    )

    const settlement = '{"status":"accepted","outcome":"succeeded","reportId":"obs_1"}'
    const batch = foldedBatch(settlement)
    const secondRange =
      batch.from.orchestration!.message === 'mail-notice'
        ? batch.from.orchestration!.messages[1]!.content!.payload!
        : [0, 0]
    const cutBatch = `${batch.text.slice(0, secondRange[0] + settlement.length - 4)}…`
    expect(
      foldedMailCard([{ type: 'text', text: cutBatch }], batch.from, true)!.items[1]!.body
    ).toBe('Please answer.')

    const custom = '{"note":"keep me even when truncated here"}'
    const customBanner = banner('msg_cccccccccccc', custom)
    const customCut = `${customBanner.text.slice(0, customBanner.mail.content!.payload![0] + 20)}…`
    expect(orchestrationMailDisplayText(customCut, customBanner.mail, true)).toBe(
      `Where is the guide\n\nPlease answer.\n\n${fenced(custom.slice(0, 20))}\n\n…`
    )
  })

  it('strips banners, internal payloads, and mail notes for multi-block messages with images', () => {
    const { text, mail } = banner(
      'msg_img',
      '{"taskId":"task_1","dispatchId":"disp_1","outcome":"succeeded"}',
      {
        notes:
          '[Agent mail. Report progress only if needed.]\n[Orca: your final message stays in Orca.]'
      }
    )
    const from: AgentMessageSource = {
      kind: 'agent',
      senders: [],
      orchestration: {
        message: 'mail-notice',
        mailbox: 'orca_session_id:11111111-1111-4111-8111-111111111111',
        dispatchId: null,
        messages: [mail]
      }
    }
    const blocks = [
      { type: 'text' as const, text },
      { type: 'image-ref' as const, path: '/store/img.png' }
    ]
    expect(agentMessageTranscriptText(blocks, from)).toBe('Where is the guide\n\nPlease answer.')
  })

  it('falls back cleanly without duplicating banners or leaking JSON when content ranges are missing or invalid', () => {
    const internal = '{"taskId":"task_1","dispatchId":"disp_1","outcome":"succeeded"}'
    const missing = foldedBatch(internal, false)
    expect(agentMessageTranscriptText([{ type: 'text', text: missing.text }], missing.from)).toBe(
      'Where is the guide\n\nPlease answer.\n\n---\n\nWhere is the guide\n\nPlease answer.'
    )

    const outOfBounds = banner('msg_oob', internal, {
      body: JSON_BODY,
      notes:
        '[Agent mail. Report progress only if needed.]\n[Orca: your final message stays in Orca.]'
    })
    const from: AgentMessageSource = {
      kind: 'agent',
      senders: [],
      orchestration: {
        message: 'mail-notice',
        mailbox: 'orca_session_id:11111111-1111-4111-8111-111111111111',
        dispatchId: null,
        messages: [
          {
            ...outOfBounds.mail,
            content: { subject: [0, 99999] }
          }
        ]
      }
    }
    expect(agentMessageTranscriptText([{ type: 'text', text: outOfBounds.text }], from)).toBe(
      `Where is the guide\n\n${JSON_BODY}`
    )
  })

  it('strips internal payload lines and trailing mail notes before shortening while shifting offsets', () => {
    const { text, mail } = banner('msg_strip', AGENT_REQUEST, {
      notes:
        '[Agent mail. Report progress only if needed.]\n[Orca: your final message stays in Orca.]'
    })
    const stripped = withoutInternalMailPayloads({
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text }],
      from: {
        kind: 'agent',
        senders: [],
        orchestration: {
          message: 'mail-notice',
          mailbox: 'orca_session_id:11111111-1111-4111-8111-111111111111',
          dispatchId: null,
          messages: [mail]
        }
      }
    })
    const nextText = stripped.blocks[0]?.type === 'text' ? stripped.blocks[0].text : ''
    expect(nextText).not.toContain('botRequest')
    expect(nextText).not.toContain('[Agent mail.')
    expect(nextText).not.toContain('[Orca:')
    const nextMail =
      stripped.from?.orchestration?.message === 'mail-notice'
        ? stripped.from.orchestration.messages[0]!
        : undefined
    expect(nextMail?.content?.payload).toBeUndefined()
    expect(orchestrationMailDisplayText(nextText, nextMail!, false)).toBe(
      'Where is the guide\n\nPlease answer.'
    )
  })
})
