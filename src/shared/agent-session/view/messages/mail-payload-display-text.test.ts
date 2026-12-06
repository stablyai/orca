import { describe, expect, it } from 'vitest'
import type {
  AgentMessageSource,
  OrchestrationMailMessage
} from '../../journal/agent-session-message-source'
import { foldedMailCard } from './folded-mail-card'
import { orchestrationMailDisplayText } from './orchestration-mail-display-text'

const FROM = 'term_scout'
const AGENT_REQUEST =
  '{"botRequest":{"from":"Scout","for":"Test Person","kind":"question: answer it"}}'

// The stored banner shape: header, subject, body, [Payload: …], reply hint, separator.
function banner(id: string, payload: string): { text: string; mail: OrchestrationMailMessage } {
  const text = [
    `──── From: ${FROM.toUpperCase()} (${FROM}) (question) ────`,
    'Subject: Where is the guide',
    'Please answer.',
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
        body: range('Please answer.'),
        payload: range(payload)
      }
    }
  }
}

function single(payload: string): string | undefined {
  const { text, mail } = banner('msg_aaaaaaaaaaaa', payload)
  return orchestrationMailDisplayText(text, mail, false)
}

function folded(payload: string): string {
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
  return foldedMailCard([{ type: 'text', text }], from)!.items[1]!.body
}

const fenced = (payload: string): string => `\`\`\`\n${payload}\n\`\`\``

describe('mail payload on a message card', () => {
  it('hides only the instructions Orca sends the receiving agent, in stored mail too', () => {
    const other = '{"taskId":"task_1","files":["a.ts"]}'
    const notJson = '{"botRequest":{"from":"Scout"'
    expect([single(AGENT_REQUEST), single(other), single(notJson)]).toEqual([
      'Where is the guide\n\nPlease answer.',
      `Where is the guide\n\nPlease answer.\n\n${fenced(other)}`,
      `Where is the guide\n\nPlease answer.\n\n${fenced(notJson)}`
    ])
    expect([folded(AGENT_REQUEST), folded(other), folded(notJson)]).toEqual([
      'Please answer.',
      `Please answer.\n\n${fenced(other)}`,
      `Please answer.\n\n${fenced(notJson)}`
    ])
  })

  it('hides a request cut by a shortened message, but keeps a cut payload that is not one', () => {
    const shown = (payload: string, keep: number): string | undefined => {
      const { text, mail } = banner('msg_aaaaaaaaaaaa', payload)
      return orchestrationMailDisplayText(
        `${text.slice(0, mail.content!.payload![0] + keep)}…`,
        mail,
        true
      )
    }
    const withImages = `${AGENT_REQUEST.slice(0, -1)},"images":["img_1","img_2"]}`
    const hidden = 'Where is the guide\n\nPlease answer.\n\n…'
    expect([
      shown(AGENT_REQUEST, 30),
      shown(AGENT_REQUEST, 47),
      shown(withImages, AGENT_REQUEST.length + 14)
    ]).toEqual([hidden, hidden, hidden])
    expect(shown('{"botRequest":not-json and a long tail of plain text', 30)).toBe(
      `Where is the guide\n\nPlease answer.\n\n${fenced('{"botRequest":not-json and a l')}\n\n…`
    )
  })
})
