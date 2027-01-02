import { describe, expect, it } from 'vitest'
import { markdownFormatEdit, type MarkdownFormat } from './native-chat-markdown-format-edits'

// `«` and `»` mark the selection, `|` a caret, so cases read as the composer shows them.
function format(marked: string, kind: MarkdownFormat): string {
  const caret = marked.indexOf('|')
  const text = marked.replace(/[«»|]/g, '')
  const start = caret !== -1 ? caret : marked.indexOf('«')
  const end = caret !== -1 ? caret : marked.indexOf('»') - 1
  const { changes, selection } = markdownFormatEdit(text, start, end, kind)
  let result = text
  for (const change of changes.toReversed()) {
    result = result.slice(0, change.from) + change.text + result.slice(change.to)
  }
  if (selection.start === selection.end) {
    return `${result.slice(0, selection.start)}|${result.slice(selection.start)}`
  }
  return `${result.slice(0, selection.start)}«${result.slice(selection.start, selection.end)}»${result.slice(selection.end)}`
}

describe('composer Markdown format edits', () => {
  it('wraps the selection and leaves it on the text, so the same command unwraps it', () => {
    expect(format('fix «this» now', 'bold')).toBe('fix **«this»** now')
    expect(format('fix **«this»** now', 'bold')).toBe('fix «this» now')
    expect(format('fix «**this**» now', 'bold')).toBe('fix «this» now')
    expect(format('fix «this» now', 'italic')).toBe('fix _«this»_ now')
    expect(format('fix «this» now', 'strike')).toBe('fix ~~«this»~~ now')
    expect(format('fix |', 'bold')).toBe('fix **|**')
    expect(format('a«b»c', 'italic')).toBe('a*«b»*c')
    expect(format('a*«b»*c', 'italic')).toBe('a«b»c')
    expect(format('**«b»**', 'italic')).toBe('**_«b»_**')
    expect(format(format('a|b', 'italic'), 'italic')).toBe('a|b')
    expect(format('**«one\ntwo»**', 'bold')).toBe('«one\ntwo»')
    expect(format('_«one\nfoo_bar»_', 'italic')).toBe('«one\nfoo_bar»')
    expect(format('**«one\n`a**b`»**', 'bold')).toBe('«one\n`a**b`»')
    expect(format('**«one\\`**\nplain\n**two`»**', 'bold')).toBe(
      '****«one\\`****\n**plain**\n****two`»****'
    )
    expect(format('**«one\n\\``a**b`»**', 'bold')).toBe('«one\n\\``a**b`»')
    expect(format('**«one `a``\n\n**two`»**', 'bold')).toBe('****«one `a``**\n\n****two`»****')
    expect(format('**«one**\nplain\n**two»**', 'bold')).toBe(
      '****«one****\n**plain**\n****two»****'
    )
  })

  it('wraps each line past its spaces, since a run cannot start with one or cross lines', () => {
    expect(format('« one \ntwo»', 'bold')).toBe(' **«one** \n**two»**')
    expect(format('**«one**\n**two»**', 'bold')).toBe('«one\ntwo»')
  })

  it('fences inline code longer than any backtick run inside it', () => {
    expect(format('run «npm i»', 'code')).toBe('run `«npm i»`')
    expect(format('run `«npm i»`', 'code')).toBe('run «npm i»')
    expect(format('«a`b»', 'code')).toBe('``«a`b»``')
    expect(format('«`x`»', 'code')).toBe('`` «`x`» ``')
    expect(format('``«a`b»``', 'code')).toBe('«a`b»')
    expect(format('`` «`x`» ``', 'code')).toBe('«`x`»')
  })

  it('links text, takes a selected address as the target, and unlinks', () => {
    expect(format('see «docs»', 'link')).toBe('see [docs](|)')
    expect(format('see «https://x.dev/a»', 'link')).toBe('see [|](https://x.dev/a)')
    expect(format('see [«docs»](https://x.dev)', 'link')).toBe('see «docs»')
    expect(format('see |', 'link')).toBe('see [|]()')
    expect(format(format('see «docs»', 'link'), 'link')).toBe('see «docs»')
    expect(format('see [«docs»](https://x.dev/a(b))', 'link')).toBe('see «docs»')
  })

  it('prefixes every written line, numbers lists, swaps list kinds and toggles off', () => {
    expect(format('«a\n\nb»', 'bulletList')).toBe('- «a\n\n- b»')
    expect(format('«a\nb»', 'orderedList')).toBe('1. «a\n2. b»')
    expect(format('- «a\n- b»', 'orderedList')).toBe('1. «a\n2. b»')
    expect(format('- «a\n- [ ] b»', 'bulletList')).toBe('«a\nb»')
    expect(format('  |a', 'quote')).toBe('  > |a')
    expect(format('## |Title', 'heading')).toBe('|Title')
    expect(format('|Title', 'heading')).toBe('# |Title')
  })

  it('fences the selected lines as a code block, or opens an empty one', () => {
    expect(format('x\n«let a»\ny', 'codeBlock')).toBe('x\n```\n«let a»\n```\ny')
    expect(format('x\n```\n«let a»\n```\ny', 'codeBlock')).toBe('x\n«let a»\ny')
    expect(format('|', 'codeBlock')).toBe('```\n|\n```')
    expect(format('x|', 'codeBlock')).toBe('```\nx|\n```')
    expect(format('«a\n```\nb»', 'codeBlock')).toBe('````\n«a\n```\nb»\n````')
    expect(format('```\na\n«b»\nc\n```', 'codeBlock')).toBe('a\n«b»\nc')
    expect(format('```\na\n«b»', 'codeBlock')).toBe('```\na\n«b»')
    expect(format('- ```\n  x\n\noutside|', 'codeBlock')).toBe('- ```\n  x\n\n```\noutside|\n```')
    expect(format('```\na\n```\n«b»\n```\nc\n```', 'codeBlock')).toBe(
      '```\na\n```\n```\n«b»\n```\n```\nc\n```'
    )
  })

  it('restores the text when any format is applied twice to what it selected', () => {
    for (const kind of ['bold', 'italic', 'strike', 'code'] as const) {
      expect(format(format('say «hello world» now', kind), kind)).toBe('say «hello world» now')
      expect(format(format('«bold  »', kind), kind)).toBe('«bold»  ')
    }
    for (const kind of ['bold', 'italic', 'strike'] as const) {
      expect(format(format('«one\ntwo»', kind), kind)).toBe('«one\ntwo»')
    }
    expect(format(format('«a`b»', 'code'), 'code')).toBe('«a`b»')
    expect(format(format('«one\ntwo»', 'code'), 'code')).toBe('«one\ntwo»')
    expect(format(format('«`a`\nb»', 'code'), 'code')).toBe('«`a`\nb»')
    expect(format('`«one\ntwo»`', 'code')).toBe('«one\ntwo»')
    expect(format('`«one`\n»`two`', 'code')).toBe('«one\n»`two`')
    expect(format(format('«x»', 'codeBlock'), 'codeBlock')).toBe('«x»')
    for (const kind of ['heading', 'quote', 'bulletList', 'orderedList'] as const) {
      expect(format(format('«one\ntwo»', kind), kind)).toBe('«one\ntwo»')
    }
  })
})
