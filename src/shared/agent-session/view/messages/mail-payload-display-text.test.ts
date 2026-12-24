import { describe, expect, it } from 'vitest'
import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import type {
  AgentMessageSource,
  OrchestrationMailMessage
} from '../../journal/agent-session-message-source'
import { agentMessageTranscriptText } from './agent-message-display-text'
import { foldedMailCard } from './folded-mail-card'
import { WORKER_REPORT_PATH_FENCE } from './mail-payload-display-text'
import { orchestrationMailDisplayText } from './orchestration-mail-display-text'

const FROM = 'term_scout'
const AGENT_REQUEST =
  '{"botRequest":{"from":"Scout","for":"Test Person","kind":"question: answer it"}}'

// The stored banner shape: header, subject, body, [Payload: …], reply hint, separator.
function banner(
  id: string,
  payload: string,
  type = 'question',
  body = 'Please answer.'
): { text: string; mail: OrchestrationMailMessage } {
  const text = [
    `──── From: ${FROM.toUpperCase()} (${FROM}) (${type}) ────`,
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

function single(payload: string, type?: string, body?: string): string | undefined {
  const { text, mail } = banner('msg_aaaaaaaaaaaa', payload, type, body)
  return orchestrationMailDisplayText(text, mail, false)
}

function folded(payload: string, type?: string, body?: string): string {
  const first = banner('msg_aaaaaaaaaaaa', payload, type, body)
  const second = banner('msg_bbbbbbbbbbbb', payload, type, body)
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

function parsedCodeBlocks(markdown: string): { lang: string | null; value: string }[] {
  const tree = unified().use(remarkParse).use(remarkGfm).parse(markdown)
  const blocks: { lang: string | null; value: string }[] = []
  const visit = (node: unknown): void => {
    if (!node || typeof node !== 'object') {
      return
    }
    if ('type' in node && node.type === 'code') {
      const lang = 'lang' in node && typeof node.lang === 'string' ? node.lang : null
      const value = 'value' in node && typeof node.value === 'string' ? node.value : ''
      blocks.push({ lang, value })
      return
    }
    if ('children' in node && Array.isArray(node.children)) {
      for (const child of node.children) {
        visit(child)
      }
    }
  }
  visit(tree)
  return blocks
}

describe('mail payload on a message card', () => {
  it('hides only the instructions Orca sends the receiving agent, in stored mail too', () => {
    const other = '{"taskId":"task_1","files":["a.ts"]}'
    const withSenderPayload =
      '{"botRequest":{"from":"Scout","for":"Test Person","kind":"question: answer it"},"senderPayload":{"taskId":"task_1"}}'
    const notJson = '{"botRequest":{"from":"Scout"'
    expect([
      single(AGENT_REQUEST),
      single(withSenderPayload),
      single(other),
      single(notJson)
    ]).toEqual([
      'Where is the guide\n\nPlease answer.',
      `Where is the guide\n\nPlease answer.\n\n${fenced('{"taskId":"task_1"}')}`,
      `Where is the guide\n\nPlease answer.\n\n${fenced(other)}`,
      'Where is the guide\n\nPlease answer.'
    ])
    expect([
      folded(AGENT_REQUEST),
      folded(withSenderPayload),
      folded(other),
      folded(notJson)
    ]).toEqual([
      'Please answer.',
      `Please answer.\n\n${fenced('{"taskId":"task_1"}')}`,
      `Please answer.\n\n${fenced(other)}`,
      'Please answer.'
    ])
  })

  it('keeps a successful worker report path literal and gives it its own fence', () => {
    const path = 'C:\\worker\\报告 #1 ```.md'
    const details = { dispatchId: 'ctx_1', outcome: 'succeeded' }
    const payload = JSON.stringify({ ...details, reportPath: path })
    const expected = ['````report-path', path, '````', '', fenced(JSON.stringify(details))].join(
      '\n'
    )
    expect(single(payload, 'worker_done')).toBe(
      `Where is the guide\n\nPlease answer.\n\n${expected}`
    )
    expect(folded(payload, 'worker_done')).toBe(`Please answer.\n\n${expected}`)
    expect(single(payload)).toBe(
      ['Where is the guide', '', 'Please answer.', '', '````', payload, '````'].join('\n')
    )
  })

  it('keeps the report-path block separate when the worker body leaves a code fence unclosed', () => {
    const path = '/tmp/worker/report.md'
    const details = { dispatchId: 'ctx_1', outcome: 'succeeded' }
    const payload = JSON.stringify({ ...details, reportPath: path })
    const bodies = [
      'Output:\n```ts\nconst x = 1',
      'Nested:\n````md\n```ts\nconst x = 1',
      'Tilde:\n~~~\nraw line',
      '- item\n  ```ts\n  const x = 1\n\nafter list'
    ]
    for (const body of bodies) {
      const foldedMarkdown = folded(payload, 'worker_done', body)
      const singleMarkdown = single(payload, 'worker_done', body)!
      expect(parsedCodeBlocks(foldedMarkdown)).toContainEqual({
        lang: WORKER_REPORT_PATH_FENCE,
        value: path
      })
      expect(parsedCodeBlocks(singleMarkdown)).toContainEqual({
        lang: WORKER_REPORT_PATH_FENCE,
        value: path
      })
    }
  })

  it('keeps the original raw payload when JSON re-serialization would be lossy', () => {
    const largeInt =
      '{"dispatchId":"ctx_1","outcome":"succeeded","reportPath":"/tmp/report.md","n":9007199254740993}'
    const duplicateKey = '{"outcome":"succeeded","reportPath":"/tmp/report.md","count":1,"count":2}'
    const nonCanonical = '{"outcome": "succeeded", "reportPath": "/tmp/report.md", "score": 1.0}'
    expect([
      single(largeInt, 'worker_done'),
      folded(largeInt, 'worker_done'),
      single(duplicateKey, 'worker_done'),
      single(nonCanonical, 'worker_done')
    ]).toEqual([
      `Where is the guide\n\nPlease answer.\n\n${fenced(largeInt)}`,
      `Please answer.\n\n${fenced(largeInt)}`,
      `Where is the guide\n\nPlease answer.\n\n${fenced(duplicateKey)}`,
      `Where is the guide\n\nPlease answer.\n\n${fenced(nonCanonical)}`
    ])
  })

  it('keeps a payload cut by a shortened message visible', () => {
    const other = '{"taskId":"task_1","files":["a.ts","b.ts"]}'
    const { text, mail } = banner('msg_aaaaaaaaaaaa', other)
    const cut = `${text.slice(0, mail.content!.payload![0] + 20)}…`
    expect(orchestrationMailDisplayText(cut, mail, true)).toBe(
      `Where is the guide\n\nPlease answer.\n\n${fenced(other.slice(0, 20))}\n\n…`
    )
    const botReq = banner('msg_bbbbbbbbbbbb', AGENT_REQUEST)
    const cutBotReq = `${botReq.text.slice(0, botReq.mail.content!.payload![0] + 30)}…`
    expect(orchestrationMailDisplayText(cutBotReq, botReq.mail, true)).toBe(
      'Where is the guide\n\nPlease answer.\n\n…'
    )
  })

  it('formats a mail notice that carries an image attachment', () => {
    const built = banner('msg_img_mail', AGENT_REQUEST)
    const from: AgentMessageSource = {
      kind: 'agent',
      senders: [],
      orchestration: {
        message: 'mail-notice',
        mailbox: 'orca_session_id:11111111-1111-4111-8111-111111111111',
        dispatchId: null,
        messages: [built.mail]
      }
    }
    const blocks = [
      { type: 'text' as const, text: built.text },
      { type: 'image-ref' as const, path: '/store/shot.png' }
    ]
    expect(agentMessageTranscriptText(blocks, from)).toBe('Where is the guide\n\nPlease answer.')
  })
})
