import { describe, expect, it } from 'vitest'
import { showSlackMentionTokens, showSlackMentionTokensInHtml } from './slack-mention-tokens'

const people = new Map([['U01ABC', 'Alice & <Co>']])
const chip = (text: string): string => `<m>${text}</m>`
const alice = '<m>@Alice &#38; &#60;Co&#62;</m>'
const draw = (html: string): { html: string; open: string[] | null } =>
  showSlackMentionTokensInHtml(html, people, chip)

describe('showSlackMentionTokensInHtml', () => {
  it('draws tokens in HTML text, the name escaped', () => {
    expect(draw('<details><summary>Hi <!here></summary><p><@U01ABC></p></details>').html).toBe(
      `<details><summary>Hi <m>@here</m></summary><p>${alice}</p></details>`
    )
  })

  it('keeps tokens in attributes, comments and code as written', () => {
    const html =
      '<a title="<@U01ABC>" alt=\'<!here>\'>x</a><!-- <textarea> <@U01ABC> --><CODE><@U01ABC></code><pre/><!here></pre><@U01ABC>'
    expect(draw(html)).toEqual({ html: html.replace(/<@U01ABC>$/, alice), open: [] })
  })

  it('stops at markup it cannot read or a closer that does not match', () => {
    expect(draw('<@U01ABC> <a b"c d="x>y <@U01ABC>">')).toEqual({
      html: `${alice} <a b"c d="x>y <@U01ABC>">`,
      open: null
    })
    expect(draw('<!DOCTYPE x> <@U01ABC>')).toEqual({ html: '<!DOCTYPE x> <@U01ABC>', open: null })
    expect(draw('<pre></code><@U01ABC></pre>')).toEqual({
      html: '<pre></code><@U01ABC></pre>',
      open: null
    })
  })

  it('leaves HTML that opens a raw-text element whole', () => {
    const html = '<div><@U01ABC><textarea><@U01ABC></textarea></div>'
    expect(draw(html)).toEqual({ html, open: null })
  })

  it('copies a label holding an encoded bracket as written', () => {
    expect(draw('<div><@U01ABC|a &lt;b&gt;> <@U01ABC|A &amp; B></div>').html).toBe(
      '<div><@U01ABC|a &lt;b&gt;> <m>@A &#38; B</m></div>'
    )
  })

  it('reads an unterminated comment or tag name in linear time', () => {
    const started = performance.now()
    expect(draw(`<div><@U01ABC></div><!--${'<!-- <a> -'.repeat(200_000)}`).html).toMatch(
      /^<div><m>/
    )
    expect(draw(`<@U01ABC><div${'a'.repeat(200_000)}`).html).toMatch(/^<m>/)
    expect(performance.now() - started).toBeLessThan(500)
  })

  it('carries code a sibling HTML node leaves open', () => {
    const tree = {
      type: 'root',
      children: [
        { type: 'html', value: '<pre>' },
        { type: 'html', value: '<div><@U01ABC></div>' },
        { type: 'html', value: '</pre></pre><div><@U01ABC></div>' }
      ]
    }
    showSlackMentionTokens(tree, people, (value) => ({ type: 'mention', value }), chip)
    expect(tree.children.map((child) => child.value)).toEqual([
      '<pre>',
      '<div><@U01ABC></div>',
      `</pre></pre><div>${alice}</div>`
    ])
  })
})
