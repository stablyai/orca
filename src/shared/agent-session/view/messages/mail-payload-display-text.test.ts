import { describe, expect, it } from 'vitest'
import type {
  AgentMessageSource,
  OrchestrationMailMessage
} from '../../journal/agent-session-message-source'
import { agentMessageTranscriptText } from './agent-message-display-text'
import { foldedMailCard } from './folded-mail-card'
import { orchestrationMailDisplayText } from './orchestration-mail-display-text'

const FROM = 'term_scout'
const AGENT_REQUEST =
  '{"botRequest":{"from":"Scout","for":"Test Person","kind":"question: answer it"}}'

// The stored banner shape: header, subject, body, [Payload: …], reply hint, separator.
function banner(
  id: string,
  payload: string,
  body = 'Please answer.'
): { text: string; mail: OrchestrationMailMessage } {
  const text = [
    `──── From: ${FROM.toUpperCase()} (${FROM}) (question) ────`,
    'Subject: Where is the guide',
    body,
    `[Payload: ${payload}]`,
    `[Reply: orca orchestration reply --id ${id} --body '...']`,
    '─'.repeat(60)
  ].join('\n')
  const range = (value: string): readonly [number, number] => {
    const start = text.indexOf(value)
    return [start, start + value.length]
  }
  return {
    text,
    mail: {
      messageId: id,
      runId: 'run_1',
      from: FROM,
      content: {
        subject: range('Where is the guide'),
        body: range(body),
        payload: range(payload)
      }
    }
  }
}

function single(payload: string): string | undefined {
  const { text, mail } = banner('msg_aaaaaaaaaaaa', payload)
  return orchestrationMailDisplayText(text, mail, false)
}

function folded(payload: string, showJson = false): string {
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
        { ...first.mail, content: shiftBy(prefix.length, first.mail) },
        { ...second.mail, content: shiftBy(offset, second.mail) }
      ]
    }
  }
  const text = `${prefix}${first.text}\n\n${second.text}`
  return foldedMailCard([{ type: 'text', text }], from, false, showJson)!.items[1]!.body
}

const fenced = (payload: string): string => `\`\`\`\n${payload}\n\`\`\``

describe('mail payload on a message card', () => {
  it('hides structured JSON payloads in single and folded mail without hiding malformed text', () => {
    const other = '{"taskId":"task_1","files":["a.ts"]}'
    const notJson = '{"botRequest":{"from":"Scout"'
    expect([single(AGENT_REQUEST), single(other), single(notJson)]).toEqual([
      'Where is the guide\n\nPlease answer.',
      'Where is the guide\n\nPlease answer.',
      `Where is the guide\n\nPlease answer.\n\n${fenced(notJson)}`
    ])
    expect(folded(other, true)).toBe(`Please answer.\n\n${fenced(other)}`)
    expect([folded(AGENT_REQUEST), folded(other), folded(notJson)]).toEqual([
      'Please answer.',
      'Please answer.',
      `Please answer.\n\n${fenced(notJson)}`
    ])
  })

  it.each([false, true])(
    'keeps body code intact across visibility changes (image attached: %s)',
    (withImage) => {
      const body = '```json\n{"example":true}\n```'
      const { text, mail } = banner('msg_aaaaaaaaaaaa', AGENT_REQUEST, body)
      const blocks = [
        { type: 'text' as const, text },
        ...(withImage
          ? [{ type: 'image-ref' as const, url: 'https://example.com/chart.png', alt: 'Chart' }]
          : [])
      ]
      const from: AgentMessageSource = {
        kind: 'agent',
        senders: [],
        orchestration: {
          message: 'mail-notice',
          mailbox: 'term_reader',
          dispatchId: null,
          messages: [mail]
        }
      }
      const visible = 'Where is the guide\n\n```json\n{"example":true}\n```'
      expect(agentMessageTranscriptText(blocks, from)).toBe(visible)
      expect(agentMessageTranscriptText(blocks, from, false, true)).toBe(
        `${visible}\n\n${fenced(AGENT_REQUEST)}`
      )
      expect(agentMessageTranscriptText(blocks, from)).toBe(visible)
    }
  )

  it('applies visibility to a truncated JSON payload', () => {
    const { text, mail } = banner('msg_aaaaaaaaaaaa', AGENT_REQUEST)
    const cut = `${text.slice(0, mail.content!.payload![0] + 30)}…`
    expect(orchestrationMailDisplayText(cut, mail, true)).toBe(
      'Where is the guide\n\nPlease answer.\n\n…'
    )
    expect(orchestrationMailDisplayText(cut, mail, true, true)).toBe(
      `Where is the guide\n\nPlease answer.\n\n${fenced(AGENT_REQUEST.slice(0, 30))}\n\n…`
    )
  })
})
