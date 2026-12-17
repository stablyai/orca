import { describe, expect, it } from 'vitest'
import {
  showSlackMentionTokens,
  showSlackMentionTokensInHtml,
  type SlackHtmlScan
} from './slack-mention-tokens'

const people = new Map([['U01ABC', 'Alice & <Co>']])
const chip = (text: string): string => `<m>${text}</m>`
const alice = '<m>@Alice &#38; &#60;Co&#62;</m>'
const draw = (html: string): { html: string; scan: SlackHtmlScan } => {
  const scan: SlackHtmlScan = { code: [], unreadable: false }
  return { html: showSlackMentionTokensInHtml(html, people, chip, scan), scan }
}
const readable = { code: [], unreadable: false }
const unreadable = { code: [], unreadable: true }

type Node = { type: string; value?: string; children?: Node[] }
const drawTree = (tree: Node): void =>
  showSlackMentionTokens(tree, people, (value) => ({ type: 'mention', value }), chip)

describe('showSlackMentionTokensInHtml', () => {
  it('draws tokens in HTML text, the name escaped', () => {
    expect(draw('<details><summary>Hi <!here></summary><p><@U01ABC></p></details>').html).toBe(
      `<details><summary>Hi <m>@here</m></summary><p>${alice}</p></details>`
    )
  })

  it('keeps tokens in attributes, comments and code as written', () => {
    const html =
      '<a title="<@U01ABC>" alt=\'<!here>\'>x</a><!-- <textarea> <@U01ABC> --><CODE><@U01ABC></code><pre/><!here></pre><@U01ABC>'
    expect(draw(html)).toEqual({ html: html.replace(/<@U01ABC>$/, alice), scan: readable })
  })

  it('stops at markup it cannot read or a closer that does not match', () => {
    expect(draw('<@U01ABC> <a b"c d="x>y <@U01ABC>">')).toEqual({
      html: `${alice} <a b"c d="x>y <@U01ABC>">`,
      scan: unreadable
    })
    expect(draw('<!DOCTYPE x> <@U01ABC>').html).toBe('<!DOCTYPE x> <@U01ABC>')
    expect(draw('<code><table><td></code><@U01ABC></td></table>').scan.unreadable).toBe(true)
    expect(draw('<code><select><option>x</code><@U01ABC></select>').scan.unreadable).toBe(true)
    expect(draw('<pre></code><@U01ABC></pre>')).toEqual({
      html: '<pre></code><@U01ABC></pre>',
      scan: { code: ['pre'], unreadable: true }
    })
  })

  it('ends comments where HTML ends them', () => {
    expect(draw('<!--><code> --> <@U01ABC></code> <!--- a --!> <@U01ABC>').html).toBe(
      `<!--><code> --> <@U01ABC></code> <!--- a --!> ${alice}`
    )
  })

  it('leaves HTML that opens a raw-text element whole', () => {
    const html = '<div><@U01ABC><textarea><@U01ABC></textarea></div>'
    expect(draw(html)).toEqual({ html, scan: unreadable })
  })

  it('copies a label holding an encoded bracket as written', () => {
    expect(draw('<div><@U01ABC|a &lt;b&gt;> <@U01ABC|A &amp; B></div>').html).toBe(
      '<div><@U01ABC|a &lt;b&gt;> <m>@A &#38; B</m></div>'
    )
  })

  it('reads unterminated comments, long tag names and many open siblings', () => {
    const siblings: Node = {
      type: 'root',
      children: Array.from({ length: 20_000 }, () => ({ type: 'html', value: '<code>' }))
    }
    expect(draw(`<div><@U01ABC></div><!--${'<!-- <a> -'.repeat(200_000)}`).html).toMatch(
      /^<div><m>/
    )
    expect(draw(`<@U01ABC><div${'a'.repeat(200_000)}`).html).toMatch(/^<m>/)
    drawTree(siblings)
    expect(siblings.children?.at(-1)).toEqual({ type: 'html', value: '<code>' })
  })

  it('carries open code through siblings and nested containers', () => {
    const tree: Node = {
      type: 'root',
      children: [
        { type: 'html', value: '<pre>' },
        { type: 'html', value: 'x <@U01ABC>' },
        { type: 'blockquote', children: [{ type: 'html', value: 'x <@U01ABC>' }] },
        { type: 'html', value: '</pre></pre><div><@U01ABC></div>' }
      ]
    }
    drawTree(tree)
    expect(tree.children).toEqual([
      { type: 'html', value: '<pre>' },
      { type: 'html', value: 'x <@U01ABC>' },
      { type: 'blockquote', children: [{ type: 'html', value: 'x <@U01ABC>' }] },
      { type: 'html', value: `</pre></pre><div>${alice}</div>` }
    ])
  })
})
