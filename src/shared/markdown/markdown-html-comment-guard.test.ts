import { describe, expect, it } from 'vitest'
import { boundUnclosedHtmlComments, guardMarkdownHtmlComments } from './markdown-html-comment-guard'

describe('boundUnclosedHtmlComments', () => {
  it.each(['\n', '\r\n', '\r'])('bounds prose blocks delimited by %j', (lineBreak) => {
    const ordinaryBlock = `Example ${'<!-- '.repeat(40)}`
    const longBlock = `Example ${'<!-- '.repeat(65)}`
    const source = [ordinaryBlock, '\t', ordinaryBlock, '', longBlock].join(lineBreak)
    const expected = [ordinaryBlock, '\t', ordinaryBlock, '', `Example ${'&lt;!-- '.repeat(65)}`]
    expect(boundUnclosedHtmlComments(source)).toBe(expected.join(lineBreak))
    const singleBlock = [ordinaryBlock, '<!-- '.repeat(25)].join(lineBreak)
    expect(boundUnclosedHtmlComments(singleBlock)).toBe(singleBlock.replaceAll('<!--', '&lt;!--'))
  })

  it.each(['```', '~~~'])('preserves literal comments inside %s fences', (marker) => {
    const openers = '<!-- '.repeat(65)
    const code = [
      `> ${marker}html`,
      `> ${openers}`,
      `> ${marker}`,
      '',
      `${marker}${marker[0]}html`,
      openers,
      marker,
      openers,
      `${marker}${marker[0]}\t`
    ].join('\r\n')
    expect(boundUnclosedHtmlComments(`${code}\r\n\r\nText ${openers}`)).toBe(
      `${code}\r\n\r\nText ${'&lt;!-- '.repeat(65)}`
    )
  })

  it('keeps a streaming offset on the same text after an escape', () => {
    const source = `Example ${'<!-- '.repeat(65)}needle`
    const guarded = guardMarkdownHtmlComments(source, 333)
    expect(guarded.offset).toBe(528)
    expect(guarded.markdown.slice(guarded.offset)).toBe('needle')
  })
})
