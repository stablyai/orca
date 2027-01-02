import { describe, expect, it } from 'vitest'
import type { BotItemCommentImage } from './items/bot-items'
import {
  collectBotItemInlineImageMatches,
  isBotItemInlineEligibleImage,
  matchBotItemCommentImage,
  prepareBotItemCommentText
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
const HASH_FILE: BotItemCommentImage = {
  path: '/host/agent-session-attachments/66666666-7777-8888-9999-000000000005/a#b.png',
  name: 'a#b.png',
  bytes: 85
}
const BAD_PERCENT_FILE: BotItemCommentImage = {
  path: '/host/agent-session-attachments/66666666-7777-8888-9999-000000000006/a b%ZZ.png',
  name: 'a b%ZZ.png',
  bytes: 86
}
const RAW_BAD_PERCENT_FILE: BotItemCommentImage = {
  path: '/host/agent-session-attachments/66666666-7777-8888-9999-000000000007/a%20b%ZZ.png',
  name: 'a%20b%ZZ.png',
  bytes: 87
}
const INVALID_UTF8_PERCENT_FILE: BotItemCommentImage = {
  path: '/host/agent-session-attachments/66666666-7777-8888-9999-000000000008/a %FF.png',
  name: 'a %FF.png',
  bytes: 88
}
const OPEN_INSIGHT = '`★ Insight ─────────────────────────────────────`'
const CLOSE_INSIGHT = '`─────────────────────────────────────────────────`'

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
    expect(matchBotItemCommentImage('a%20b%ZZ.png', [BAD_PERCENT_FILE])).toBe(BAD_PERCENT_FILE)
    expect(matchBotItemCommentImage('a%20b%25ZZ.png', [BAD_PERCENT_FILE])).toBe(BAD_PERCENT_FILE)
    expect(matchBotItemCommentImage('a%20%FF.png', [INVALID_UTF8_PERCENT_FILE])).toBe(
      INVALID_UTF8_PERCENT_FILE
    )
    expect(matchBotItemCommentImage('a%20b%ZZ.png', [RAW_BAD_PERCENT_FILE])).toBe(
      RAW_BAD_PERCENT_FILE
    )
  })

  it('does not throw on lone UTF-16 surrogates in destinations', () => {
    expect(() => matchBotItemCommentImage('a\uD800.png', [COMMITTED_A])).not.toThrow()
    expect(matchBotItemCommentImage('a\uD800.png', [COMMITTED_A])).toBeNull()
  })

  it('does not unescape backslashes a second time after the Markdown parser boundary', () => {
    expect(matchBotItemCommentImage('a\\#b.png', [HASH_FILE])).toBeNull()
    expect(matchBotItemCommentImage('a%5C#b.png', [HASH_FILE])).toBeNull()
    expect(matchBotItemCommentImage('a#b.png', [HASH_FILE])).toBe(HASH_FILE)
  })

  it('rejects path traversal, subdirectories, absolute paths, UNC paths, and URI schemes', () => {
    const encodedTraversalFile: BotItemCommentImage = {
      path: '/host/agent-session-attachments/66666666-7777-8888-9999-000000000009/..%2Foption-a.png',
      name: '..%2Foption-a.png',
      bytes: 89
    }
    expect(matchBotItemCommentImage('..%2Foption-a.png', [encodedTraversalFile])).toBeNull()
    expect(matchBotItemCommentImage('..%2F%ZZoption-a.png', [COMMITTED_A])).toBeNull()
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

  it('does not throw on lone UTF-16 surrogates and keeps attachments in the bottom strip', () => {
    for (const markdown of ['![x](a\uD800.png)', '<img src="a\uD800.png">']) {
      const result = collectBotItemInlineImageMatches(markdown, [COMMITTED_A])
      expect(result.hasInlineImages).toBe(false)
      expect(result.referencedImages).toEqual([])
      expect(result.unreferencedImages).toEqual([COMMITTED_A])
    }
  })

  it('mirrors desktop Claude Insight quoting so indented lines inside Insight blocks stay code', () => {
    const indented = [OPEN_INSIGHT, '    ![x](option-a.png)', CLOSE_INSIGHT].join('\n')
    const indentedResult = collectBotItemInlineImageMatches(indented, [COMMITTED_A])
    expect(indentedResult.referencedImages).toEqual([])
    expect(indentedResult.unreferencedImages).toEqual([COMMITTED_A])

    const unindented = [OPEN_INSIGHT, '![x](option-a.png)', CLOSE_INSIGHT].join('\n')
    const unindentedResult = collectBotItemInlineImageMatches(unindented, [COMMITTED_A])
    expect(unindentedResult.referencedImages).toEqual([COMMITTED_A])
    expect(unindentedResult.unreferencedImages).toEqual([])
  })

  it('ignores images inside GFM surplus table cells that are discarded during rendering', () => {
    const oneColSurplus = ['| H |', '|---|', '| value | ![x](option-a.png) |'].join('\n')
    expect(
      collectBotItemInlineImageMatches(oneColSurplus, [COMMITTED_A]).unreferencedImages
    ).toEqual([COMMITTED_A])

    const twoColSurplus = ['| a | b |', '| --- | --- |', '| x | y | ![x](option-a.png) |'].join(
      '\n'
    )
    expect(
      collectBotItemInlineImageMatches(twoColSurplus, [COMMITTED_A]).unreferencedImages
    ).toEqual([COMMITTED_A])

    const mixedRow = [
      '| a | b |',
      '| --- | --- |',
      '| x | ![in](option-a.png) | ![drop](extra.png) |'
    ].join('\n')
    const mixedResult = collectBotItemInlineImageMatches(mixedRow, [COMMITTED_A, COMMITTED_EXTRA])
    expect(mixedResult.referencedImages).toEqual([COMMITTED_A])
    expect(mixedResult.unreferencedImages).toEqual([COMMITTED_EXTRA])
  })

  it('discovers images inside referenced GFM footnotes in reference order and skips unrendered footnotes', () => {
    const referenced = ['See note.[^x]', '', '[^x]: ![x](option-a.png)'].join('\n')
    const referencedResult = collectBotItemInlineImageMatches(referenced, [COMMITTED_A])
    expect(referencedResult.referencedImages).toEqual([COMMITTED_A])
    expect(referencedResult.unreferencedImages).toEqual([])

    const unreferenced = '[^x]: ![x](option-a.png)'
    const unreferencedResult = collectBotItemInlineImageMatches(unreferenced, [COMMITTED_A])
    expect(unreferencedResult.referencedImages).toEqual([])
    expect(unreferencedResult.unreferencedImages).toEqual([COMMITTED_A])

    const onlyInSurplusCell = [
      '| H |',
      '|---|',
      '| v | [^x] |',
      '',
      '[^x]: ![x](option-a.png)'
    ].join('\n')
    const surplusFootnoteResult = collectBotItemInlineImageMatches(onlyInSurplusCell, [COMMITTED_A])
    expect(surplusFootnoteResult.referencedImages).toEqual([])
    expect(surplusFootnoteResult.unreferencedImages).toEqual([COMMITTED_A])

    const ordered = [
      'First [^b] then [^a]',
      '',
      '[^a]: ![a](option-a.png)',
      '[^b]: ![b](extra.png)'
    ].join('\n')
    const orderedResult = collectBotItemInlineImageMatches(ordered, [COMMITTED_A, COMMITTED_EXTRA])
    expect(orderedResult.referencedImages).toEqual([COMMITTED_EXTRA, COMMITTED_A])
  })

  it('collects valid desktop carousel fence slides and leaves invalid carousel fences as code', () => {
    const validCarousel = [
      '```carousel',
      '![First](extra.png)',
      '<!-- slide -->',
      '![Second](option-a.png)',
      '<!-- slide -->',
      '![Remote](https://example.com/slide.png)',
      '```'
    ].join('\n')
    const validResult = collectBotItemInlineImageMatches(validCarousel, [
      COMMITTED_A,
      COMMITTED_EXTRA
    ])
    expect(validResult.referencedImages).toEqual([COMMITTED_EXTRA, COMMITTED_A])
    expect(validResult.unreferencedImages).toEqual([])
    expect(validResult.hasRemoteImages).toBe(true)

    const invalidCarousel = ['```carousel', 'not an image', '![A](option-a.png)', '```'].join('\n')
    const invalidResult = collectBotItemInlineImageMatches(invalidCarousel, [COMMITTED_A])
    expect(invalidResult.referencedImages).toEqual([])
    expect(invalidResult.unreferencedImages).toEqual([COMMITTED_A])

    // Renderer selects only the first `language-*` token (`CommentMarkdownDocumentPre`), so a
    // second `language-carousel` class renders as ordinary code rather than a carousel.
    const secondClassCarousel = collectBotItemInlineImageMatches(
      '<pre><code class="language-text language-carousel">![x](option-a.png)</code></pre>',
      [COMMITTED_A]
    )
    expect(secondClassCarousel.referencedImages).toEqual([])
    expect(secondClassCarousel.unreferencedImages).toEqual([COMMITTED_A])

    const firstClassCarousel = collectBotItemInlineImageMatches(
      '<pre><code class="language-carousel language-text">![x](option-a.png)</code></pre>',
      [COMMITTED_A]
    )
    expect(firstClassCarousel.referencedImages).toEqual([COMMITTED_A])
    expect(firstClassCarousel.unreferencedImages).toEqual([])
  })

  it('excludes raw HTML images inside highlighted code blocks while preserving unhighlighted ones', () => {
    // NativeChatCodeBlock replaces `<pre>` children with highlighted text when both language and
    // extracted text are non-empty, so raw `<img>` descendants do not render inline.
    const highlightedCodeImg = collectBotItemInlineImageMatches(
      '<pre><code class="language-text">prefix<img src="option-a.png"></code></pre>',
      [COMMITTED_A]
    )
    expect(highlightedCodeImg.referencedImages).toEqual([])
    expect(highlightedCodeImg.unreferencedImages).toEqual([COMMITTED_A])

    const invalidCarouselRawImg = collectBotItemInlineImageMatches(
      '<pre><code class="language-carousel">not-carousel<img src="option-a.png"></code></pre>',
      [COMMITTED_A]
    )
    expect(invalidCarouselRawImg.referencedImages).toEqual([])
    expect(invalidCarouselRawImg.unreferencedImages).toEqual([COMMITTED_A])

    // When either language is absent or extracted text is empty, NativeChatCodeBlock renders its
    // React children intact so raw `<img>` descendants still render inline.
    const languageEmptyTextImg = collectBotItemInlineImageMatches(
      '<pre><code class="language-text"><img src="option-a.png"></code></pre>',
      [COMMITTED_A]
    )
    expect(languageEmptyTextImg.referencedImages).toEqual([COMMITTED_A])
    expect(languageEmptyTextImg.unreferencedImages).toEqual([])

    const plainPreCodeImg = collectBotItemInlineImageMatches(
      '<pre><code>prefix<img src="option-a.png"></code></pre>',
      [COMMITTED_A]
    )
    expect(plainPreCodeImg.referencedImages).toEqual([COMMITTED_A])
    expect(plainPreCodeImg.unreferencedImages).toEqual([])
  })

  it('does not falsely match escaped backslashes or fail on malformed percent sequences', () => {
    const escapedBackslash = collectBotItemInlineImageMatches('![x](a\\\\#b.png)', [HASH_FILE])
    expect(escapedBackslash.referencedImages).toEqual([])
    expect(escapedBackslash.unreferencedImages).toEqual([HASH_FILE])

    const escapedHash = collectBotItemInlineImageMatches('![x](a\\#b.png)', [HASH_FILE])
    expect(escapedHash.referencedImages).toEqual([HASH_FILE])
    expect(escapedHash.unreferencedImages).toEqual([])

    const mixedPercent = collectBotItemInlineImageMatches('![x](<a b%ZZ.png>)', [BAD_PERCENT_FILE])
    expect(mixedPercent.referencedImages).toEqual([BAD_PERCENT_FILE])
    expect(mixedPercent.unreferencedImages).toEqual([])
  })

  it('tracks rendered raw HTML img elements while ignoring HTML comments, links, and file URIs', () => {
    const rawImg = collectBotItemInlineImageMatches('<img src="option-a.png" alt="Shot">', [
      COMMITTED_A
    ])
    expect(rawImg.referencedImages).toEqual([COMMITTED_A])

    const commented = collectBotItemInlineImageMatches(
      '<!-- <img src="option-a.png"> -->\n<!-- ![x](extra.png) -->',
      [COMMITTED_A, COMMITTED_EXTRA]
    )
    expect(commented.referencedImages).toEqual([])
    expect(commented.unreferencedImages).toEqual([COMMITTED_A, COMMITTED_EXTRA])

    const linkAndFileUri = collectBotItemInlineImageMatches(
      '[Inspect](option-a.png)\n\n![Blocked](file:///etc/passwd.png)',
      [COMMITTED_A]
    )
    expect(linkAndFileUri.referencedImages).toEqual([])
    expect(linkAndFileUri.unreferencedImages).toEqual([COMMITTED_A])
  })
})

describe('[Image #N] prompt markers', () => {
  it('rewrites in-range markers to indexed destinations and leaves dangling markers literal', () => {
    const prepared = prepareBotItemCommentText('See [Image #1] and [Image #2], then [Image #9].', [
      COMMITTED_A,
      COMMITTED_SPACE
    ])
    expect(prepared.text).toContain('![Image #1](orca-bot-item-image-marker/1)')
    expect(prepared.text).toContain('![Image #2](orca-bot-item-image-marker/2)')
    expect(prepared.text).toContain('[Image #9]')
    expect(prepared.markers.map((marker) => marker.number)).toEqual([1, 2])
    expect(prepared.markers.map((marker) => marker.image)).toEqual([COMMITTED_A, COMMITTED_SPACE])
  })

  it('maps markers by 1-based index in reading order interleaved with Markdown images', () => {
    const result = collectBotItemInlineImageMatches(
      '[Image #2] before ![A](option-a.png) after [Image #1]',
      [COMMITTED_A, COMMITTED_SPACE, COMMITTED_EXTRA]
    )
    expect(result.referencedImages).toEqual([COMMITTED_SPACE, COMMITTED_A])
    expect(result.unreferencedImages).toEqual([COMMITTED_EXTRA])
    expect(result.galleryImages).toEqual([COMMITTED_SPACE, COMMITTED_A, COMMITTED_EXTRA])
  })

  it('renders a repeated marker at each occurrence but lists the image once', () => {
    const prepared = prepareBotItemCommentText('[Image #1] and [Image #1]', [COMMITTED_A])
    expect(prepared.text.match(/orca-bot-item-image-marker\/1/g)).toHaveLength(2)

    const result = collectBotItemInlineImageMatches('[Image #1] and [Image #1]', [
      COMMITTED_A,
      COMMITTED_EXTRA
    ])
    expect(result.referencedImages).toEqual([COMMITTED_A])
    expect(result.unreferencedImages).toEqual([COMMITTED_EXTRA])
    expect(result.galleryImages).toEqual([COMMITTED_A, COMMITTED_EXTRA])
  })

  it('keeps out-of-range markers visible and leaves every image in the bottom strip', () => {
    const text = 'Look [Image #3] here'
    const prepared = prepareBotItemCommentText(text, [COMMITTED_A, COMMITTED_EXTRA])
    expect(prepared.text).toBe(text)

    const result = collectBotItemInlineImageMatches(text, [COMMITTED_A, COMMITTED_EXTRA])
    expect(result.hasInlineImages).toBe(false)
    expect(result.referencedImages).toEqual([])
    expect(result.unreferencedImages).toEqual([COMMITTED_A, COMMITTED_EXTRA])
  })

  it('does not rewrite markers inside inline code or fenced blocks', () => {
    const markdown = [
      '`[Image #1]`',
      '',
      '```',
      '[Image #2]',
      '```',
      '',
      '~~~',
      '[Image #3]',
      '~~~'
    ].join('\n')
    const images = [COMMITTED_A, COMMITTED_SPACE, COMMITTED_PARENS]

    expect(prepareBotItemCommentText(markdown, images).text).toBe(markdown)
    const result = collectBotItemInlineImageMatches(markdown, images)
    expect(result.referencedImages).toEqual([])
    expect(result.unreferencedImages).toEqual(images)
  })

  it('maps a marker index exactly when two attachments share a filename', () => {
    const duplicate: BotItemCommentImage = {
      path: '/host/agent-session-attachments/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee/option-a.png',
      name: 'option-a.png',
      bytes: 150
    }
    const result = collectBotItemInlineImageMatches('[Image #2]', [COMMITTED_A, duplicate])
    expect(result.referencedImages).toEqual([duplicate])
    expect(result.unreferencedImages).toEqual([COMMITTED_A])
  })

  it('does not inline a marker image outside committed paths or the staged scope', () => {
    const result = collectBotItemInlineImageMatches('[Image #1]', [UNCOMMITTED_DISK])
    expect(result.referencedImages).toEqual([])
    expect(result.unreferencedImages).toEqual([UNCOMMITTED_DISK])

    const staged = new Set([UNCOMMITTED_DISK.path])
    const stagedResult = collectBotItemInlineImageMatches('[Image #1]', [UNCOMMITTED_DISK], staged)
    expect(stagedResult.referencedImages).toEqual([UNCOMMITTED_DISK])
  })

  it('keeps the Markdown filename path working alongside markers in the same comment', () => {
    const result = collectBotItemInlineImageMatches('![Markdown](option-a.png) then [Image #2]', [
      COMMITTED_A,
      COMMITTED_SPACE
    ])
    expect(result.referencedImages).toEqual([COMMITTED_A, COMMITTED_SPACE])
    expect(result.unreferencedImages).toEqual([])
  })
})
