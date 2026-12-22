import { describe, expect, it } from 'vitest'
import { AGENT_SESSION_ATTACHMENTS_DIR_NAME } from '../../agent-session/agent-session-attachments'
import { nativeChatReplyAttachmentDisplay } from './native-chat-reply-attachment-display'
import { nativeChatAttachmentDisplay } from './native-chat-text-attachment-references'

const STORED = `/tmp/${AGENT_SESSION_ATTACHMENTS_DIR_NAME}/0b0f1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d/report.pdf`

describe('nativeChatReplyAttachmentDisplay', () => {
  it.each([
    ['indented code', `Run:\n\n    @${STORED}\n\nthen wait`],
    ['tab-indented code', `Run:\n\n\t@${STORED}`],
    ['indented code in a list', `- Run:\n\n      @${STORED}`],
    ['a blockquoted tilde fence', `> ~~~\n> @${STORED}\n> ~~~`],
    ['a blockquoted backtick fence', `> \`\`\`\n> @${STORED}\n> \`\`\``],
    ['a fence in a list', `1. Run:\n\n   - Now:\n\n     ~~~\n     @${STORED}\n     ~~~`],
    ['a top-level fence', `~~~\n@${STORED}\n~~~`],
    ['an unclosed fence', `\`\`\`\n@${STORED}`],
    ['a code span', `Read \`@${STORED}\` first`],
    ['code after a byte order mark', `\uFEFF> ~~~\n> @${STORED}\n> ~~~`]
  ])('leaves a stored path in %s as text', (_name, text) => {
    expect(nativeChatReplyAttachmentDisplay(text)).toEqual({ text, paths: [] })
  })

  it('cards a path beside code, and one on an indented line that only continues a paragraph', () => {
    expect(
      nativeChatReplyAttachmentDisplay(`See @${STORED}.\n\n> ~~~\n> @${STORED}\n> ~~~`)
    ).toEqual({ text: `See.\n\n> ~~~\n> @${STORED}\n> ~~~`, paths: [STORED] })
    expect(nativeChatReplyAttachmentDisplay(`The report:\n    @${STORED}`)).toEqual({
      text: 'The report:',
      paths: [STORED]
    })
  })

  it('tidies punctuation left by a card in replies only', () => {
    expect(nativeChatReplyAttachmentDisplay(`@"${STORED}"!`).text).toBe('')
    expect(nativeChatAttachmentDisplay(`@"${STORED}"!`)).toEqual({ text: '!', paths: [STORED] })
    expect(nativeChatAttachmentDisplay(`See @"${STORED}"!`).text).toBe('See !')
  })
})
