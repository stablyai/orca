import { describe, expect, it } from 'vitest'
import { parseMarkdownImageCarousel } from './markdown-carousel'

const slides = [
  '![Map](</work/styles/map one.png> "Map caption")',
  '<!-- slide -->',
  '![Lesson](./lesson.png)'
].join('\n')

describe('markdown-carousel', () => {
  it('preserves Windows path separators while decoding entities and other Markdown destinations', () => {
    const source = [
      String.raw`![Banner](C:\repo\.github\banner.png)`,
      String.raw`![Asset](C:\repo\_assets\img.png)`,
      String.raw`![Escaped](C:\\repo\\.github\\banner.png)`,
      String.raw`![Shared](\\server\share\&amp;logo.png)`,
      String.raw`![Remote](https://example.org/a\_b.png?x=1&amp;y=2)`,
      String.raw`![Local](/work/map\.png)`
    ].join('\n<!-- slide -->\n')

    expect(parseMarkdownImageCarousel(source)).toEqual([
      { alt: 'Banner', src: String.raw`C:\repo\.github\banner.png` },
      { alt: 'Asset', src: String.raw`C:\repo\_assets\img.png` },
      { alt: 'Escaped', src: String.raw`C:\repo\.github\banner.png` },
      { alt: 'Shared', src: String.raw`\\server\share\&logo.png` },
      { alt: 'Remote', src: 'https://example.org/a_b.png?x=1&y=2' },
      { alt: 'Local', src: '/work/map.png' }
    ])
  })

  it('decodes Markdown escapes in filenames under escaped Windows drive and UNC roots', () => {
    const source = [
      String.raw`![Drive underscore](C:\\repo\\a\_b.png)`,
      String.raw`![Drive dot](C:\\repo\\a\.png)`,
      String.raw`![UNC underscore](\\\\server\\share\\a\_b.png)`,
      String.raw`![UNC dot](\\\\server\\share\\a\.png)`
    ].join('\n<!-- slide -->\n')

    expect(parseMarkdownImageCarousel(source)).toEqual([
      { alt: 'Drive underscore', src: String.raw`C:\repo\a_b.png` },
      { alt: 'Drive dot', src: String.raw`C:\repo\a.png` },
      { alt: 'UNC underscore', src: String.raw`\\server\share\a_b.png` },
      { alt: 'UNC dot', src: String.raw`\\server\share\a.png` }
    ])
  })

  it('distinguishes Windows route groups from Markdown escapes in image names', () => {
    const source = [
      String.raw`![Route](C:\repo\app\(auth)\logo.png)`,
      String.raw`![Shared](\\server\share\(auth)/logo.png)`,
      String.raw`![Native](C:\repo\a\(1\).png)`,
      String.raw`![Forward](C:/repo/a\).png)`
    ].join('\n<!-- slide -->\n')

    expect(parseMarkdownImageCarousel(source)).toEqual([
      { alt: 'Route', src: String.raw`C:\repo\app\(auth)\logo.png` },
      { alt: 'Shared', src: String.raw`\\server\share\(auth)/logo.png` },
      { alt: 'Native', src: String.raw`C:\repo\a(1).png` },
      { alt: 'Forward', src: 'C:/repo/a).png' }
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
    expect(parseMarkdownImageCarousel('![Invalid](data:image/png;base64,AAAA)')).toBeNull()
  })
})
