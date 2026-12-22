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
    ['a pre HTML block', `<pre>\n@${STORED}\n</pre>`],
    ['an inline HTML code span', `Saved <code>@${STORED}</code> here`],
    ['an HTML code span with attributes', `Saved <CODE class="x">see @${STORED} now</CODE> here`],
    ['an HTML code span with a quoted <', `<code title="a < b">see @${STORED} now</code> here`],
    ['HTML code after a literal backslash', `See \\\\<code>see @${STORED} now</code>`],
    [
      'HTML code with a long attribute',
      `<code title="${'x'.repeat(600)}">see @${STORED} now</code>`
    ],
    ['HTML code over several blocks', `<code>\n\n@${STORED}\n\n</code>\n\nBye`],
    ['a hidden HTML comment', `Done.\n\n<!-- source: @${STORED} -->\n\nBye`],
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

  it.each([
    [`**@${STORED}**`, ''],
    [`Made **@${STORED}**.`, 'Made.'],
    [`_@${STORED}_ and ~~@${STORED}~~`, 'and'],
    [`***@${STORED}*** is **ready**`, 'is **ready**'],
    [`**Report: @${STORED}** is ready`, 'Report: is ready'],
    [`**@${STORED} is ready**`, 'is ready'],
    [`**Read \`@${STORED}\`** then @${STORED}`, `**Read \`@${STORED}\`** then`]
  ])('cards an emphasized path without its markers: %s', (text, shown) => {
    expect(nativeChatReplyAttachmentDisplay(text)).toEqual({ text: shown, paths: [STORED] })
  })

  it.each([
    ['an escaped HTML code opener', 'See \\<code> here.\n\n'],
    ['an unterminated inline comment opener', 'Use <!-- as the opener.\n\n'],
    ['a comment opener in an attribute', '<span title="<!--">Hi</span> '],
    ['closed HTML code', '<code>x</code> and <pre>y</pre> ']
  ])('cards a path after %s', (_name, before) => {
    expect(nativeChatReplyAttachmentDisplay(`${before}@${STORED}`)).toEqual({
      text: before.trimEnd(),
      paths: [STORED]
    })
  })

  it('ends an emphasized name where its emphasis ends, whatever follows', () => {
    expect(nativeChatReplyAttachmentDisplay(`See **@${STORED}**.Next`)).toEqual({
      text: 'See .Next',
      paths: [STORED]
    })
  })

  it('separates text that follows an emphasized path directly', () => {
    expect(nativeChatReplyAttachmentDisplay(`See **@${STORED}**—next`)).toEqual({
      text: 'See —next',
      paths: [STORED]
    })
  })

  it('keeps emphasis that holds no stored path', () => {
    const bold = '**See @/components/button.tsx in agent-session-attachments**'
    expect(nativeChatReplyAttachmentDisplay(`${bold} and @${STORED}`)).toEqual({
      text: `${bold} and`,
      paths: [STORED]
    })
  })

  it('keeps emphasis characters that belong to the file name', () => {
    for (const name of ['__q3__.pdf', 'a*b*.pdf', 'notes_.txt']) {
      const path = STORED.replace('report.pdf', name)
      expect(nativeChatReplyAttachmentDisplay(`See @${path}`).paths).toEqual([path])
      expect(nativeChatReplyAttachmentDisplay(`**@"${path}"**`).paths).toEqual([path])
    }
  })

  it('tidies punctuation left by a card in replies only', () => {
    expect(nativeChatReplyAttachmentDisplay(`@"${STORED}"!`).text).toBe('')
    expect(nativeChatAttachmentDisplay(`@"${STORED}"!`)).toEqual({ text: '!', paths: [STORED] })
    expect(nativeChatAttachmentDisplay(`See @"${STORED}"!`).text).toBe('See !')
  })
})
