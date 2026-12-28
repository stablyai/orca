import { describe, expect, it } from 'vitest'
import { parseMarkdownImageCarousel } from './markdown-carousel'

const slides = [
  '![Map](</work/styles/map one.png> "Map caption")',
  '<!-- slide -->',
  '![Lesson](./lesson.png)'
].join('\n')

describe('markdown-carousel', () => {
  it('keeps Windows path separators while still decoding Markdown escapes', () => {
    const source = [
      String.raw`![Banner](C:\repo\.github\banner.png)`,
      String.raw`![Shared](\\server\share\(auth)\logo.png)`,
      String.raw`![Preview](<C:\Screenshots\(Old versions)\preview.png>)`,
      String.raw`![Native](C:\repo\a\(1\).png)`,
      String.raw`![Escaped](\\\\server\\share\\a\_b.png)`,
      String.raw`![Remote](https://example.org/a\_b.png?x=1&amp;y=2)`
    ].join('\n<!-- slide -->\n')

    expect(parseMarkdownImageCarousel(source)).toEqual([
      { alt: 'Banner', src: String.raw`C:\repo\.github\banner.png` },
      { alt: 'Shared', src: String.raw`\\server\share\(auth)\logo.png` },
      { alt: 'Preview', src: String.raw`C:\Screenshots\(Old versions)\preview.png` },
      { alt: 'Native', src: String.raw`C:\repo\a(1).png` },
      { alt: 'Escaped', src: String.raw`\\server\share\a_b.png` },
      { alt: 'Remote', src: 'https://example.org/a_b.png?x=1&y=2' }
    ])
  })

  it('keeps captions separate from Windows paths and preserves spaces in bracketed folders', () => {
    const source = [
      String.raw`![x](C:\foo\(bar "caption)/test")`,
      String.raw`![y](<C:\(Old versions)\a.png>)`
    ].join('\n<!-- slide -->\n')

    expect(parseMarkdownImageCarousel(source)).toEqual([
      { alt: 'x', src: String.raw`C:\foo(bar`, title: 'caption)/test' },
      { alt: 'y', src: String.raw`C:\(Old versions)\a.png` }
    ])
  })

  it('returns null for non-image slides, empty slides, nested fences, or blocked schemes', () => {
    expect(parseMarkdownImageCarousel('')).toBeNull()
    expect(parseMarkdownImageCarousel(`${slides}\nOther content`)).toBeNull()
    expect(parseMarkdownImageCarousel(`${slides}\n<!-- slide -->\n`)).toBeNull()
    expect(
      parseMarkdownImageCarousel(
        ['![One](one.png)', '<!-- slide -->', '```ts\nconst x = 1\n```'].join('\n')
      )
    ).toBeNull()
    expect(parseMarkdownImageCarousel('![Invalid](javascript:alert(1))')).toBeNull()
    expect(parseMarkdownImageCarousel('![Invalid](unsupported&colon;image.png)')).toBeNull()
    expect(parseMarkdownImageCarousel(String.raw`![Invalid](javascript\:\repo\img.png)`)).toBeNull()
    expect(parseMarkdownImageCarousel('![Invalid](java&#x09;script:alert(1))')).toBeNull()
    expect(
      parseMarkdownImageCarousel(String.raw`![Invalid](C:\Screenshots\(Old versions)\preview.png)`)
    ).toBeNull()
    expect(
      parseMarkdownImageCarousel('![Invalid](<C:\\Screenshots\\(Old\tversions)\\preview.png>)')
    ).toBeNull()
    expect(parseMarkdownImageCarousel('![Invalid](data:image/png;base64,AAAA)')).toBeNull()
  })
})
