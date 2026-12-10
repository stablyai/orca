import { describe, expect, it } from 'vitest'
import { showSlackMentionTokens, showSlackMentionTokensInHtml } from './slack-mention-tokens'

const people = new Map([['U01ABC', 'Alice & <Co>']])
const chip = (text: string): string => `<m>${text}</m>`
const draw = (html: string, depth = 0): { html: string; depth: number } =>
  showSlackMentionTokensInHtml(html, people, chip, depth)

describe('showSlackMentionTokensInHtml', () => {
  it('draws tokens in HTML text, the name escaped', () => {
    expect(draw('<details><summary>Hi <!here></summary><p><@U01ABC></p></details>').html).toBe(
      '<details><summary>Hi <m>@here</m></summary><p><m>@Alice &#38; &#60;Co&#62;</m></p></details>'
    )
  })

  it('keeps tokens in attributes, comments and code as written', () => {
    const html =
      '<a title="<@U01ABC>" alt=\'<!here>\'>x</a><!-- <@U01ABC> --><CODE><@U01ABC></code><pre/><!here></pre>'
    expect(draw(html)).toEqual({ html, depth: 0 })
  })

  it('stops at markup it cannot read', () => {
    expect(draw('<@U01ABC> <a b"c d="x>y <@U01ABC>">').html).toBe(
      '<m>@Alice &#38; &#60;Co&#62;</m> <a b"c d="x>y <@U01ABC>">'
    )
    expect(draw('<!DOCTYPE x> <@U01ABC>')).toEqual({
      html: '<!DOCTYPE x> <@U01ABC>',
      depth: Infinity
    })
  })

  it('leaves HTML that opens a raw-text element as written', () => {
    const html = '<div><@U01ABC><textarea><@U01ABC></textarea></div>'
    expect(draw(html)).toEqual({ html, depth: Infinity })
  })

  it('copies a label holding an encoded bracket as written', () => {
    expect(draw('<div><@U01ABC|a &lt;b&gt;> <@U01ABC|A &amp; B></div>').html).toBe(
      '<div><@U01ABC|a &lt;b&gt;> <m>@A &#38; B</m></div>'
    )
  })

  it('reads a long unterminated comment in linear time', () => {
    const html = `<div><@U01ABC></div><!--${'<!-- <a> -'.repeat(200_000)}`
    const started = performance.now()
    expect(draw(html).html.startsWith('<div><m>')).toBe(true)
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
      '</pre></pre><div><m>@Alice &#38; &#60;Co&#62;</m></div>'
    ])
  })
})
