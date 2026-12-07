import { describe, expect, it } from 'vitest'
import { AGENT_SESSION_ATTACHMENTS_DIR_NAME } from '../../agent-session/agent-session-attachments'
import {
  nativeChatAttachmentDisplay,
  nativeChatAttachmentPaths,
  stripNativeChatAttachmentTokens
} from './native-chat-text-attachment-references'

const STORED_DIR = `/tmp/${AGENT_SESSION_ATTACHMENTS_DIR_NAME}/0b0f1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d`

describe('native-chat-text-attachment-references display stripping', () => {
  it('drops a carded token and keeps surrounding text', () => {
    expect(stripNativeChatAttachmentTokens('@/Users/alex/Downloads/report.pdf please review')).toBe(
      'please review'
    )
    expect(stripNativeChatAttachmentTokens('please review @/Users/alex/Downloads/report.pdf')).toBe(
      'please review'
    )
    expect(
      stripNativeChatAttachmentTokens(
        'compare @/Users/alex/Downloads/a.pdf with @/Users/alex/Downloads/b.pdf today'
      )
    ).toBe('compare with today')
    expect(
      stripNativeChatAttachmentTokens('@/Users/alex/Downloads/report.pdf\nplease check page 2')
    ).toBe('please check page 2')
    expect(
      stripNativeChatAttachmentTokens('please check page 2\n@/Users/alex/Downloads/report.pdf')
    ).toBe('please check page 2')
    expect(
      stripNativeChatAttachmentTokens('first\n@/Users/alex/Downloads/report.pdf\nsecond')
    ).toBe('first\nsecond')
    expect(
      stripNativeChatAttachmentTokens('first\n\n@/Users/alex/Downloads/report.pdf\n\nsecond')
    ).toBe('first\n\nsecond')
    expect(
      stripNativeChatAttachmentTokens('@"C:\\Users\\alex\\Downloads\\report.pdf"\r\nplease check')
    ).toBe('please check')
  })

  it('drops quoted paths with spaces, Windows paths, and stored attachments', () => {
    const quoted = '@"/Users/alex/Downloads/quarterly report 2.pdf" sorry heres the full one'
    expect(nativeChatAttachmentDisplay(quoted)).toEqual({
      text: 'sorry heres the full one',
      paths: ['/Users/alex/Downloads/quarterly report 2.pdf']
    })

    expect(
      stripNativeChatAttachmentTokens(
        "@'/Users/alex/Downloads/quarterly report 2.pdf' check this one"
      )
    ).toBe('check this one')

    expect(
      nativeChatAttachmentDisplay('@"C:\\Users\\alex\\Downloads\\draft notes.pdf" review this')
    ).toEqual({
      text: 'review this',
      paths: ['C:\\Users\\alex\\Downloads\\draft notes.pdf']
    })

    const storedNoExt = `${STORED_DIR}/Makefile`
    expect(nativeChatAttachmentDisplay(`@${storedNoExt} review build rules`)).toEqual({
      text: 'review build rules',
      paths: [storedNoExt]
    })
  })

  it('handles several files and returns empty text when a message is only files', () => {
    expect(nativeChatAttachmentDisplay('@"/Users/alex/Downloads/quarterly report 2.pdf"')).toEqual({
      text: '',
      paths: ['/Users/alex/Downloads/quarterly report 2.pdf']
    })

    expect(
      nativeChatAttachmentDisplay(
        '@"/Users/alex/Downloads/a 1.pdf" @"/Users/alex/Downloads/b 2.pdf"'
      )
    ).toEqual({
      text: '',
      paths: ['/Users/alex/Downloads/a 1.pdf', '/Users/alex/Downloads/b 2.pdf']
    })

    expect(
      nativeChatAttachmentDisplay(
        '@"/Users/alex/Downloads/a 1.pdf"\n@"/Users/alex/Downloads/b 2.pdf"'
      )
    ).toEqual({
      text: '',
      paths: ['/Users/alex/Downloads/a 1.pdf', '/Users/alex/Downloads/b 2.pdf']
    })

    expect(
      nativeChatAttachmentDisplay(
        'compare @"/Users/alex/Downloads/a 1.pdf" @"/Users/alex/Downloads/b 2.pdf" please'
      )
    ).toEqual({
      text: 'compare please',
      paths: ['/Users/alex/Downloads/a 1.pdf', '/Users/alex/Downloads/b 2.pdf']
    })

    expect(
      nativeChatAttachmentDisplay(
        '@"/Users/alex/Downloads/a 1.pdf" check @"/Users/alex/Downloads/a 1.pdf"'
      )
    ).toEqual({
      text: 'check',
      paths: ['/Users/alex/Downloads/a 1.pdf']
    })
  })

  it('keeps paths mentioned without a card while dropping carded tokens', () => {
    const relativeMention = 'compare @src/app.ts with /Users/alex/Downloads/report.pdf'
    expect(nativeChatAttachmentPaths(relativeMention)).toEqual([])
    expect(stripNativeChatAttachmentTokens(relativeMention)).toBe(relativeMention)

    const noExtension = 'check @/Users/alex/Downloads/Makefile'
    expect(nativeChatAttachmentPaths(noExtension)).toEqual([])
    expect(stripNativeChatAttachmentTokens(noExtension)).toBe(noExtension)

    const inlineCode = 'see `@"/Users/alex/Downloads/quarterly report 2.pdf"` for reference'
    expect(nativeChatAttachmentPaths(inlineCode)).toEqual([])
    expect(stripNativeChatAttachmentTokens(inlineCode)).toBe(inlineCode)

    const fencedCode = '```\n@"/Users/alex/Downloads/quarterly report 2.pdf"\n```'
    expect(nativeChatAttachmentPaths(fencedCode)).toEqual([])
    expect(stripNativeChatAttachmentTokens(fencedCode)).toBe(fencedCode)

    const mixed =
      '@"/Users/alex/Downloads/quarterly report 2.pdf" compare with @src/report.ts and `@"/Users/alex/Downloads/quarterly report 2.pdf"`'
    expect(nativeChatAttachmentDisplay(mixed)).toEqual({
      text: 'compare with @src/report.ts and `@"/Users/alex/Downloads/quarterly report 2.pdf"`',
      paths: ['/Users/alex/Downloads/quarterly report 2.pdf']
    })
  })
})
