import { describe, expect, it } from 'vitest'
import { AGENT_SESSION_ATTACHMENTS_DIR_NAME } from '../../agent-session/agent-session-attachments'
import {
  nativeChatAttachmentDisplay,
  nativeChatAttachmentPaths,
  stripNativeChatAttachmentTokens
} from './native-chat-text-attachment-references'

const STORED_DIR = `/tmp/${AGENT_SESSION_ATTACHMENTS_DIR_NAME}/0b0f1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d`

describe('native-chat-text-attachment-references display stripping', () => {
  it('drops carded tokens and keeps surrounding text across positions and line breaks', () => {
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
      stripNativeChatAttachmentTokens('first\n@/Users/alex/Downloads/report.pdf\nsecond')
    ).toBe('first\nsecond')
    expect(
      stripNativeChatAttachmentTokens(
        '@"C:\\Users\\alex\\Downloads\\draft notes.pdf"\r\nplease check'
      )
    ).toBe('please check')
  })

  it('drops quoted paths with spaces, Windows paths, and stored attachments', () => {
    expect(
      nativeChatAttachmentDisplay(
        '@"/Users/alex/Downloads/quarterly report 2.pdf" sorry heres the full one'
      )
    ).toEqual({
      text: 'sorry heres the full one',
      paths: ['/Users/alex/Downloads/quarterly report 2.pdf']
    })

    const storedNoExt = `${STORED_DIR}/Makefile`
    expect(nativeChatAttachmentDisplay(`@${storedNoExt} review build rules`)).toEqual({
      text: 'review build rules',
      paths: [storedNoExt]
    })
  })

  it('drops several files and returns empty text when a message is only files', () => {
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
        '@"/Users/alex/Downloads/a 1.pdf" check @"/Users/alex/Downloads/a 1.pdf"'
      )
    ).toEqual({
      text: 'check',
      paths: ['/Users/alex/Downloads/a 1.pdf']
    })
  })

  it('keeps paths mentioned without a card while dropping carded tokens', () => {
    const noCards = [
      'compare @src/app.ts with /Users/alex/Downloads/report.pdf',
      'check @/Users/alex/Downloads/Makefile',
      'see `@"/Users/alex/Downloads/quarterly report 2.pdf"` for reference',
      '``@"/tmp/report.pdf"``',
      '``foo ` @"/tmp/report.pdf" bar``',
      '```\n@"/Users/alex/Downloads/quarterly report 2.pdf"\n```'
    ]
    for (const input of noCards) {
      expect(nativeChatAttachmentDisplay(input)).toEqual({ text: input, paths: [] })
    }

    expect(stripNativeChatAttachmentTokens('@/tmp/report.pdf compare `@"/tmp/a  b.pdf"`')).toBe(
      'compare `@"/tmp/a  b.pdf"`'
    )

    const mixed =
      '@"/Users/alex/Downloads/quarterly report 2.pdf" compare with @src/report.ts and `@"/Users/alex/Downloads/quarterly report 2.pdf"`'
    expect(nativeChatAttachmentDisplay(mixed)).toEqual({
      text: 'compare with @src/report.ts and `@"/Users/alex/Downloads/quarterly report 2.pdf"`',
      paths: ['/Users/alex/Downloads/quarterly report 2.pdf']
    })
  })

  it('masks many fenced blocks in one pass while keeping outside attachment references', () => {
    const fencedBlocks = Array.from(
      { length: 2000 },
      (_, index) => `\`\`\`ts\nimport x${index} from '@/code/ignored-${index}.ts'\n\`\`\``
    ).join('\n')
    const input = `${fencedBlocks}\nplease check @/Users/alex/Downloads/report.pdf`

    expect(nativeChatAttachmentPaths(input)).toEqual(['/Users/alex/Downloads/report.pdf'])
    expect(nativeChatAttachmentDisplay(input)).toEqual({
      text: `${fencedBlocks}\nplease check`,
      paths: ['/Users/alex/Downloads/report.pdf']
    })
  })
})
