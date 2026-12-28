import { describe, expect, it } from 'vitest'
import type { BotItemCommentImage } from './items/bot-items'
import {
  collectBotItemInlineImageMatches,
  isBotItemInlineEligibleImage,
  matchBotItemCommentImage
} from './bot-item-inline-images'

const COMMITTED_A: BotItemCommentImage = {
  path: '/host/agent-session-attachments/11111111-2222-3333-4444-555555555555/option-a.png',
  name: 'option-a.png',
  bytes: 100
}
const COMMITTED_SPACE: BotItemCommentImage = {
  path: '/host/agent-session-attachments/22222222-3333-4444-5555-666666666666/option b.png',
  name: 'option b.png',
  bytes: 200
}
const COMMITTED_PARENS: BotItemCommentImage = {
  path: '/host/agent-session-attachments/33333333-4444-5555-6666-777777777777/screen(1).png',
  name: 'screen(1).png',
  bytes: 300
}
const COMMITTED_EXTRA: BotItemCommentImage = {
  path: '/host/agent-session-attachments/44444444-5555-6666-7777-888888888888/extra.png',
  name: 'extra.png',
  bytes: 400
}
const UNCOMMITTED_DISK: BotItemCommentImage = {
  path: '/Users/demo/secrets/private.png',
  name: 'private.png',
  bytes: 500
}
const SPACE_FILE: BotItemCommentImage = {
  path: '/host/agent-session-attachments/66666666-7777-8888-9999-000000000001/a b.png',
  name: 'a b.png',
  bytes: 60
}
const ENCODED_NAME_FILE: BotItemCommentImage = {
  path: '/host/agent-session-attachments/66666666-7777-8888-9999-000000000002/a%20b.png',
  name: 'a%20b.png',
  bytes: 70
}
const AMPERSAND_FILE: BotItemCommentImage = {
  path: '/host/agent-session-attachments/66666666-7777-8888-9999-000000000003/a&b.png',
  name: 'a&b.png',
  bytes: 80
}

describe('matchBotItemCommentImage', () => {
  const attachments = [COMMITTED_A, COMMITTED_SPACE, COMMITTED_PARENS]

  it('matches bare names, relative ./ prefixes, angle brackets, URL-encoded spaces, and optional query/hash', () => {
    expect(matchBotItemCommentImage('option-a.png', attachments)).toBe(COMMITTED_A)
    expect(matchBotItemCommentImage('./option-a.png', attachments)).toBe(COMMITTED_A)
    expect(matchBotItemCommentImage('././option-a.png', attachments)).toBe(COMMITTED_A)
    expect(matchBotItemCommentImage('<option b.png>', attachments)).toBe(COMMITTED_SPACE)
    expect(matchBotItemCommentImage('option%20b.png', attachments)).toBe(COMMITTED_SPACE)
    expect(matchBotItemCommentImage('./option%20b.png?v=2#zoom', attachments)).toBe(COMMITTED_SPACE)
    expect(matchBotItemCommentImage('screen(1).png', attachments)).toBe(COMMITTED_PARENS)
  })

  it('handles literal percent characters and malformed percent-encoding without throwing', () => {
    const literalPercent: BotItemCommentImage = {
      path: '/host/agent-session-attachments/55555555-6666-7777-8888-999999999999/100%20done.png',
      name: '100%20done.png',
      bytes: 80
    }
    expect(matchBotItemCommentImage('100%20done.png', [literalPercent])).toBe(literalPercent)
    expect(matchBotItemCommentImage('bad%ZZ.png', [COMMITTED_A])).toBeNull()
  })

  it('rejects path traversal, subdirectories, absolute paths, UNC paths, and URI schemes', () => {
    const unsafe = [
      '../option-a.png',
      './../option-a.png',
      '..%2Foption-a.png',
      '%2e%2e%2foption-a.png',
      '..\\option-a.png',
      'nested/option-a.png',
      'nested%2Foption-a.png',
      '/option-a.png',
      '\\option-a.png',
      '//server/share/option-a.png',
      'C:\\attachments\\option-a.png',
      'file:///host/agent-session-attachments/11111111-2222-3333-4444-555555555555/option-a.png',
      'https://example.com/option-a.png',
      'http://example.com/option-a.png',
      'data:image/png;base64,AAAA',
      'javascript:alert(1)',
      'orca-file:///option-a.png'
    ]
    for (const raw of unsafe) {
      expect(matchBotItemCommentImage(raw, attachments), raw).toBeNull()
    }
  })

  it('only admits committed store paths unless explicitly authorized as pending staged paths', () => {
    expect(isBotItemInlineEligibleImage(COMMITTED_A)).toBe(true)
    expect(isBotItemInlineEligibleImage(UNCOMMITTED_DISK)).toBe(false)
    expect(matchBotItemCommentImage('private.png', [UNCOMMITTED_DISK])).toBeNull()

    const staged = new Set([UNCOMMITTED_DISK.path])
    expect(isBotItemInlineEligibleImage(UNCOMMITTED_DISK, staged)).toBe(true)
    expect(matchBotItemCommentImage('private.png', [UNCOMMITTED_DISK], staged)).toBe(
      UNCOMMITTED_DISK
    )
  })
})

describe('collectBotItemInlineImageMatches', () => {
  it('collects inline, titled, bracketed, table, and reference-style images and deduplicates bottom attachments', () => {
    const markdown = [
      '## Comparison',
      '',
      '![Option [B]](<option b.png> "Split panel")',
      '',
      '| Variant | Shot |',
      '| --- | --- |',
      "| Primary | ![See `code]` here](./option-a.png 'Tooltip') |",
      '| Detail | ![Paren](screen\\(1\\).png) |',
      '| Repeat | ![Again][ref-a] |',
      '',
      '[Ref-A]: ./option-a.png "First definition wins"',
      '[ref-a]: extra.png'
    ].join('\n')

    const result = collectBotItemInlineImageMatches(markdown, [
      COMMITTED_A,
      COMMITTED_SPACE,
      COMMITTED_PARENS,
      COMMITTED_EXTRA
    ])

    expect(result.hasInlineImages).toBe(true)
    expect(result.referencedImages).toEqual([COMMITTED_SPACE, COMMITTED_A, COMMITTED_PARENS])
    expect(result.unreferencedImages).toEqual([COMMITTED_EXTRA])
    expect(result.galleryImages).toEqual([
      COMMITTED_SPACE,
      COMMITTED_A,
      COMMITTED_PARENS,
      COMMITTED_EXTRA
    ])
  })

  it('supports collapsed and shortcut reference-style images', () => {
    const markdown = [
      'Collapsed: ![Option A][] and shortcut: ![Option B].',
      '',
      '[option a]: option-a.png',
      '[option   b]: <option b.png>'
    ].join('\n')

    const result = collectBotItemInlineImageMatches(markdown, [
      COMMITTED_A,
      COMMITTED_SPACE,
      COMMITTED_EXTRA
    ])

    expect(result.referencedImages).toEqual([COMMITTED_A, COMMITTED_SPACE])
    expect(result.unreferencedImages).toEqual([COMMITTED_EXTRA])
  })

  it('ignores image syntax inside inline code spans, fenced blocks, indented blocks, and escapes', () => {
    const markdown = [
      'Inline code: `![Inline](option-a.png)` and ``![Double](option%20b.png)``.',
      'Escaped: \\![Escaped](extra.png).',
      '',
      '```markdown',
      '![Backtick fence](option-a.png)',
      '[code-ref]: option-a.png',
      '```',
      '',
      '~~~md',
      '![Tilde fence](option%20b.png)',
      '~~~',
      '',
      '    ![Indented code](extra.png)',
      '',
      'Reference pointing to definition trapped inside fence: ![Ref][code-ref]'
    ].join('\n')

    const all = [COMMITTED_A, COMMITTED_SPACE, COMMITTED_EXTRA]
    const result = collectBotItemInlineImageMatches(markdown, all)

    expect(result.hasInlineImages).toBe(false)
    expect(result.referencedImages).toEqual([])
    expect(result.unreferencedImages).toEqual(all)
    expect(result.galleryImages).toEqual(all)
  })

  it('keeps duplicate-basename sibling attachments in the bottom strip instead of dropping them', () => {
    const duplicateA: BotItemCommentImage = {
      path: '/host/agent-session-attachments/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee/option-a.png',
      name: 'option-a.png',
      bytes: 150
    }
    const result = collectBotItemInlineImageMatches('![First](option-a.png)', [
      COMMITTED_A,
      duplicateA
    ])

    expect(result.referencedImages).toEqual([COMMITTED_A])
    expect(result.unreferencedImages).toEqual([duplicateA])
    expect(result.galleryImages).toEqual([COMMITTED_A, duplicateA])
  })

  it('leaves bottom attachments untouched when markdown references missing files or non-images', () => {
    const markdown =
      '![Missing](missing.png) and ![Doc](report.pdf) and ![Traversal](../option-a.png)'
    const result = collectBotItemInlineImageMatches(markdown, [COMMITTED_A, COMMITTED_EXTRA])

    expect(result.hasInlineImages).toBe(false)
    expect(result.referencedImages).toEqual([])
    expect(result.unreferencedImages).toEqual([COMMITTED_A, COMMITTED_EXTRA])
  })

  it('resolves multiline and container reference definitions and decoded character references', () => {
    const multiline = ['![x][r]', '', '[r]:', '  option-a.png'].join('\n')
    expect(collectBotItemInlineImageMatches(multiline, [COMMITTED_A]).referencedImages).toEqual([
      COMMITTED_A
    ])

    const blockquoted = ['![x][r]', '', '> [r]: option-a.png'].join('\n')
    expect(collectBotItemInlineImageMatches(blockquoted, [COMMITTED_A]).referencedImages).toEqual([
      COMMITTED_A
    ])

    const entity = collectBotItemInlineImageMatches('![x](a&amp;b.png)', [AMPERSAND_FILE])
    expect(entity.referencedImages).toEqual([AMPERSAND_FILE])
    // The parser boundary already decoded the entity; the matcher takes that decoded destination.
    expect(matchBotItemCommentImage('a&b.png', [AMPERSAND_FILE])).toBe(AMPERSAND_FILE)
  })

  it('does not decode character references a second time and match a sibling attachment', () => {
    const literalEntityFile: BotItemCommentImage = {
      path: '/host/agent-session-attachments/66666666-7777-8888-9999-000000000004/a&amp;b.png',
      name: 'a&amp;b.png',
      bytes: 90
    }
    // The Markdown parser decodes `&amp;amp;` once to `a&amp;b.png`; a second decode would wrongly
    // satisfy the sibling attachment literally named `a&b.png`.
    const result = collectBotItemInlineImageMatches('![x](a&amp;amp;b.png)', [
      AMPERSAND_FILE,
      literalEntityFile
    ])
    expect(result.referencedImages).toEqual([literalEntityFile])
    expect(result.unreferencedImages).toEqual([AMPERSAND_FILE])
  })

  it('does not treat image syntax inside chat math as an image reference', () => {
    const inlineMath = collectBotItemInlineImageMatches('$![x](option-a.png)$', [COMMITTED_A])
    expect(inlineMath.referencedImages).toEqual([])
    expect(inlineMath.unreferencedImages).toEqual([COMMITTED_A])

    const displayMath = collectBotItemInlineImageMatches('$$![x](option-a.png)$$', [COMMITTED_A])
    expect(displayMath.referencedImages).toEqual([])

    const escapedParenMath = collectBotItemInlineImageMatches('\\(![x](option-a.png)\\)', [
      COMMITTED_A
    ])
    expect(escapedParenMath.referencedImages).toEqual([])

    // An unclosed math delimiter renders as ordinary text, so the image still counts.
    const unclosed = collectBotItemInlineImageMatches('$![x](option-a.png)', [COMMITTED_A])
    expect(unclosed.referencedImages).toEqual([COMMITTED_A])
  })

  it('does not treat images inside container code fences as references', () => {
    const markdown = [
      '> ~~~',
      '> ![x](option-a.png)',
      '> ~~~',
      '',
      '- ~~~',
      '  ![x](option-a.png)',
      '  ~~~'
    ].join('\n')
    const result = collectBotItemInlineImageMatches(markdown, [COMMITTED_A])

    expect(result.hasInlineImages).toBe(false)
    expect(result.referencedImages).toEqual([])
    expect(result.unreferencedImages).toEqual([COMMITTED_A])
  })

  it('ignores image syntax inside link destinations and reference definition titles', () => {
    const markdown = [
      '[link](https://example.com/![x](option-a.png))',
      '',
      '[ref]: extra.png "![x](option-a.png)"',
      '',
      '![x][ref]'
    ].join('\n')
    const result = collectBotItemInlineImageMatches(markdown, [COMMITTED_A, COMMITTED_EXTRA])

    expect(result.referencedImages).toEqual([COMMITTED_EXTRA])
    expect(result.unreferencedImages).toEqual([COMMITTED_A])
  })

  it('keeps one attachment identity for literal-space and percent-encoded destinations', () => {
    const images = [SPACE_FILE, ENCODED_NAME_FILE]
    for (const markdown of ['![x](<a b.png>)', '![x](a%20b.png)']) {
      const result = collectBotItemInlineImageMatches(markdown, images)
      expect(result.referencedImages).toEqual([SPACE_FILE])
      expect(result.unreferencedImages).toEqual([ENCODED_NAME_FILE])
      expect(result.galleryImages).toEqual([SPACE_FILE, ENCODED_NAME_FILE])
    }

    // The desktop/mobile renderers hand the encoded src for the angle-bracket destination.
    expect(matchBotItemCommentImage('a%20b.png', images)).toBe(SPACE_FILE)
    expect(matchBotItemCommentImage('a b.png', images)).toBe(SPACE_FILE)
  })

  it('flags remote image destinations, but not remote URLs trapped in code', () => {
    const remote = collectBotItemInlineImageMatches('![Shot](https://example.com/a.png)', [])
    expect(remote.hasRemoteImages).toBe(true)
    expect(remote.hasInlineImages).toBe(false)

    const local = collectBotItemInlineImageMatches('![Shot](option-a.png)', [COMMITTED_A])
    expect(local.hasRemoteImages).toBe(false)

    const fenced = collectBotItemInlineImageMatches(
      ['```', '![Shot](https://example.com/a.png)', '```'].join('\n'),
      []
    )
    expect(fenced.hasRemoteImages).toBe(false)
  })
})
