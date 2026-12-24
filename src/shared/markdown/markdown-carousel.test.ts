import { describe, expect, it } from 'vitest'
import {
  hasMarkdownCarouselCodeClass,
  isMarkdownCarouselLanguage,
  parseMarkdownImageCarousel
} from './markdown-carousel'

const slides = [
  '![Map](</work/styles/map one.png> "Map caption")',
  '<!-- slide -->',
  '![Lesson](./lesson.png)'
].join('\n')

describe('markdown-carousel', () => {
  it('recognizes carousel fence languages and code classes case-insensitively', () => {
    expect(isMarkdownCarouselLanguage('carousel')).toBe(true)
    expect(isMarkdownCarouselLanguage('CAROUSEL')).toBe(true)
    expect(isMarkdownCarouselLanguage('carousel title=demo')).toBe(true)
    expect(isMarkdownCarouselLanguage('mermaid')).toBe(false)
    expect(isMarkdownCarouselLanguage('')).toBe(false)

    expect(hasMarkdownCarouselCodeClass('language-carousel')).toBe(true)
    expect(hasMarkdownCarouselCodeClass('hljs language-Carousel')).toBe(true)
    expect(hasMarkdownCarouselCodeClass('language-carousels')).toBe(false)
    expect(hasMarkdownCarouselCodeClass(undefined)).toBe(false)
  })

  it('parses one Markdown image per slide across relative, POSIX, Windows, file, and https paths', () => {
    expect(parseMarkdownImageCarousel(slides.replaceAll('\n', '\r\n'))).toEqual([
      { src: '/work/styles/map one.png', alt: 'Map', title: 'Map caption' },
      { src: './lesson.png', alt: 'Lesson' }
    ])
    expect(
      parseMarkdownImageCarousel(
        [
          '![Win forward](C:/work/map.png)',
          '<!--  SLIDE  -->',
          '![Win backslash](C:\\work\\map_(1).png)',
          '<!-- slide -->',
          '![File](file:///Users/demo/forest.png)',
          '<!-- slide -->',
          "![Web](https://example.com/a.png 'Single quoted')"
        ].join('\n')
      )
    ).toEqual([
      { src: 'C:/work/map.png', alt: 'Win forward' },
      { src: 'C:\\work\\map_(1).png', alt: 'Win backslash' },
      { src: 'file:///Users/demo/forest.png', alt: 'File' },
      { src: 'https://example.com/a.png', alt: 'Web', title: 'Single quoted' }
    ])
  })

  it('decodes CommonMark escapes and character references once before URL checks', () => {
    expect(parseMarkdownImageCarousel('![A &amp; \\[B\\]](./a&amp;b.png "A &#x26; B")')).toEqual([
      { src: './a&b.png', alt: 'A & [B]', title: 'A & B' }
    ])

    expect(parseMarkdownImageCarousel('![Literal](./a\\&amp;b.png)')).toEqual([
      { src: './a&amp;b.png', alt: 'Literal' }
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
    expect(parseMarkdownImageCarousel('![Invalid](java&#x09;script:alert(1))')).toBeNull()
    expect(parseMarkdownImageCarousel('![Invalid](data:image/png;base64,AAAA)')).toBeNull()
  })

  it('preserves large strings with repeated non-entity ampersands', () => {
    const repeated = '&x'.repeat(20_000)
    expect(parseMarkdownImageCarousel(`![${repeated}](https://example.com/a.png)`)).toEqual([
      { src: 'https://example.com/a.png', alt: repeated }
    ])
  })
})
