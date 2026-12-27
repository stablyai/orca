import { describe, expect, it } from 'vitest'
import { parseMarkdownImageCarousel } from './markdown-carousel'

const slides = [
  '![Map](</work/styles/map one.png> "Map caption")',
  '<!-- slide -->',
  '![Lesson](./lesson.png)'
].join('\n')

describe('markdown-carousel', () => {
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
})
