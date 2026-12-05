import { describe, expect, it } from 'vitest'
import {
  BOT_REQUEST_FIXTURE_CHAT,
  botRequestMailFixture
} from '../../bot-request-mail.test-fixture'
import { agentMessageTranscriptText } from './agent-message-display-text'
import { BOT_REQUEST_MAIL_KINDS, botRequestMail, botRequestMailShownHere } from './bot-request-mail'
import { AGENT_STATUS_RULE } from '../../../orchestration/mailbox/agent-status-rule'

type Mail = ReturnType<typeof botRequestMailFixture>

const read = (message: Mail, shortened = false) =>
  botRequestMail(message.blocks, message.from, shortened)

/** The fixture's one mail, and its source with that mail replaced. */
function only(message: Mail) {
  const orchestration = message.from.orchestration
  if (orchestration?.message !== 'mail-notice' || !orchestration.messages[0]?.content) {
    throw new Error('fixture')
  }
  const member = orchestration.messages[0]
  return {
    member,
    content: member.content!,
    from: (messages: typeof orchestration.messages) => ({
      ...message.from,
      orchestration: { ...orchestration, messages }
    })
  }
}

const notes = (view: Record<string, unknown>, id = 'msg_bot_request') =>
  JSON.stringify({
    botRequest: {
      from: 'Release Captain',
      for: 'your owner',
      kind: BOT_REQUEST_MAIL_KINDS.question,
      answer: `orca orchestration reply --id ${id} --body "<your answer>"`,
      answerAppears: "Release Captain's conversation, waking it to finish the job",
      ...view
    }
  })

describe('botRequestMail', () => {
  it('reads a question and a handoff as the subject and body alone', () => {
    for (const purpose of ['question', 'handoff'] as const) {
      expect(read(botRequestMailFixture({ purpose }))).toEqual({
        purpose,
        messageId: 'msg_bot_request',
        mailbox: `orca_session_id:${BOT_REQUEST_FIXTURE_CHAT}`,
        text: 'Is the 2.14 install page ready to publish?\n\nCheck the Linux tarball steps against the new layout.'
      })
    }
  })

  it('reads the mail with each note Orca adds as it delivers it', () => {
    for (const delivered of ['rule', 'answers-there', 'rule-and-stays'] as const) {
      expect(read(botRequestMailFixture({ delivered }))?.purpose).toBe('question')
    }
  })

  it('leaves mail followed by anything other than those notes', () => {
    const rule = `[Agent mail. ${AGENT_STATUS_RULE}]`
    const placed = botRequestMailFixture({ delivered: 'answers-there' })
    const first = placed.blocks[0]
    const withPlace = first?.type === 'text' ? first.text : ''
    const plain = botRequestMailFixture()
    const plainFirst = plain.blocks[0]
    const full = plainFirst?.type === 'text' ? plainFirst.text : ''
    for (const text of [
      `${full}\n\n[Orca: answer in the thread.]`,
      `${full}\n\n${rule}\nMore`,
      `${full}\n\n${rule}\n${rule}`,
      `${withPlace}\n${rule}`,
      `${withPlace}\n`,
      `${full}\n${rule}`
    ]) {
      expect(botRequestMail([{ type: 'text', text }], plain.from)).toBeNull()
    }
  })

  it('reads a request with a subject alone', () => {
    expect(read(botRequestMailFixture({ body: '' }))?.text).toBe(
      'Is the 2.14 install page ready to publish?'
    )
  })

  it('leaves an FYI as it is', () => {
    expect(read(botRequestMailFixture({ purpose: 'status' }))).toBeNull()
  })

  it('leaves mail whose notes are malformed', () => {
    for (const bad of [
      '{"botRequest":',
      '[]',
      JSON.stringify({ botRequest: 'question' }),
      JSON.stringify({ botRequest: JSON.parse(notes({})).botRequest, images: ['a.png'] }),
      notes({ extra: 'x' }),
      notes({ for: 3 }),
      notes({ answer: undefined })
    ]) {
      expect(read(botRequestMailFixture({ notes: bad }))).toBeNull()
    }
  })

  it('leaves mail whose request id is not this message', () => {
    expect(read(botRequestMailFixture({ notes: notes({}, 'msg_other') }))).toBeNull()
    // The reply line names this message, the notes another.
    const message = botRequestMailFixture({ messageId: 'msg_other', notes: notes({}) })
    expect(read(message)).toBeNull()
  })

  it("leaves mail whose kind doesn't match its type", () => {
    expect(read(botRequestMailFixture({ purpose: 'handoff', notes: notes({}) }))).toBeNull()
  })

  it("leaves an older sender's notes, worded or shaped as Orca no longer writes them", () => {
    expect(read(botRequestMailFixture({ notes: notes({ kind: 'question' }) }))).toBeNull()
    const message = botRequestMailFixture()
    const { member, content, from } = only(message)
    const withoutNotes = from([
      { ...member, content: { subject: content.subject, body: content.body } }
    ])
    expect(botRequestMail(message.blocks, withoutNotes)).toBeNull()
  })

  it('leaves notes that are not the last field Orca wrapped', () => {
    const message = botRequestMailFixture()
    const { member, content, from } = only(message)
    const [start, end] = content.payload!
    const moved = from([{ ...member, content: { ...content, payload: [start - 1, end] as const } }])
    expect(botRequestMail(message.blocks, moved)).toBeNull()
    // Anything after Orca's reply line, before or after its closing rule.
    const first = message.blocks[0]
    const full = first?.type === 'text' ? first.text : ''
    const rule = '─'.repeat(60)
    for (const text of [full.replace(`\n${rule}`, `\n[More]\n${rule}`), `${full}\n`]) {
      expect(botRequestMail([{ type: 'text', text }], message.from)).toBeNull()
    }
  })

  it('leaves a body that only looks like notes', () => {
    const body = `[Payload: ${notes({})}]`
    const message = botRequestMailFixture({ body, notes: '{}' })
    expect(read(message)).toBeNull()
  })

  it('leaves shortened, image and multi-message mail', () => {
    const message = botRequestMailFixture()
    expect(read(message, true)).toBeNull()
    expect(
      botRequestMail([...message.blocks, { type: 'image-ref', url: 'a.png' }], message.from)
    ).toBeNull()
    const { member, from } = only(message)
    const twice = from([member, member])
    expect(botRequestMail(message.blocks, twice)).toBeNull()
  })

  it('keeps the full text, notes included, for Copy', () => {
    const message = botRequestMailFixture()
    expect(agentMessageTranscriptText(message.blocks, message.from)).toContain(
      "orca orchestration reply --id msg_bot_request --body '<your answer>'"
    )
  })

  it('reads mail Orca wrote before it single-quoted the reply example', () => {
    const message = botRequestMailFixture()
    const block = message.blocks[0]
    if (block?.type !== 'text') {
      throw new Error('fixture')
    }
    // The reply line after the notes, as Orca wrote it then; the notes' ranges still hold.
    const older = block.text.replace("--body '...']", '--body "..."]')
    expect(older).not.toBe(block.text)
    expect(botRequestMail([{ type: 'text', text: older }], message.from)?.purpose).toBe('question')
  })
})

describe('botRequestMailShownHere', () => {
  const OTHER_CHAT = '33333333-3333-4333-8333-333333333333'
  const request = (mailbox?: string) => {
    const mail = read(botRequestMailFixture({ mailbox }))
    if (!mail) {
      throw new Error('fixture')
    }
    return mail
  }

  it('hides the notes in the chat Orca delivered an admitted request to, directly or through a Run', () => {
    expect(botRequestMailShownHere(request(), { admitted: true }, BOT_REQUEST_FIXTURE_CHAT)).toBe(
      true
    )
    // The Run's mailbox, read by its coordinator; the record now names no chat.
    const run = request('run:run_docs')
    expect(
      botRequestMailShownHere(run, { admitted: true, chatId: null }, BOT_REQUEST_FIXTURE_CHAT)
    ).toBe(true)
  })

  it("hides a Run's mail in each chat Orca delivered it to after the coordinator changes", () => {
    // Orca writes the mail into a chat only as it delivers it there: the old coordinator's chat keeps
    // what it got, and the new one gets the Run's unread mail through the same mailbox.
    const run = request('run:run_docs')
    expect(botRequestMailShownHere(run, { admitted: true }, BOT_REQUEST_FIXTURE_CHAT)).toBe(true)
    expect(botRequestMailShownHere(run, { admitted: true }, OTHER_CHAT)).toBe(true)
    // Mail Orca delivered to one chat's own mailbox, read anywhere else, keeps its notes.
    expect(botRequestMailShownHere(request(), { admitted: true }, OTHER_CHAT)).toBe(false)
  })

  it('keeps the notes when the host admitted no such request', () => {
    for (const mailbox of [undefined, 'run:run_docs']) {
      expect(
        botRequestMailShownHere(
          request(mailbox),
          { admitted: false, chatId: null },
          BOT_REQUEST_FIXTURE_CHAT
        )
      ).toBe(false)
    }
    expect(botRequestMailShownHere(request(), null, BOT_REQUEST_FIXTURE_CHAT)).toBe(false)
  })

  it('reads an older host by the chat it names', () => {
    const chat = BOT_REQUEST_FIXTURE_CHAT
    expect(botRequestMailShownHere(request(), { chatId: chat }, chat)).toBe(true)
    expect(botRequestMailShownHere(request(), { chatId: OTHER_CHAT }, chat)).toBe(false)
    expect(botRequestMailShownHere(request('run:run_docs'), { chatId: null }, chat)).toBe(false)
  })
})
