import { describe, expect, it } from 'vitest'
import { decodeHtmlEntities } from '../text/html-entities'
import { markdownPlainText } from './markdown-plain-text'

describe('markdownPlainText HTML comments', () => {
  it.each([
    ['<!-- summary -->\nAll checks passed.', 'All checks passed.'],
    ['<!-- summary --> All checks passed.', 'All checks passed.'],
    ['Check <!-- note --> status.', 'Check status.'],
    ['pass<!-- note -->word', 'password'],
    ['x <!-- ` --> `<!-- keep -->`', 'x <!-- keep -->'],
    ['- <!-- hidden\n  secret -->\n- Visible', 'Visible'],
    ['- <!-- a --> Visible', 'Visible'],
    ['- [ ] <!-- a\nb -->\n- Visible', 'Visible'],
    ['> <!-- unfinished\nVisible\n-->', 'Visible -->'],
    ['<!--\n> hidden\n-->\nAll checks passed.', 'All checks passed.'],
    ['<!--\n- hidden\n\nmore\n-->\nAll checks passed.', 'All checks passed.'],
    ['<!--\n```\nnot a fence\n-->\nAll checks passed.', 'All checks passed.'],
    ['<!--> All checks passed.', 'All checks passed.'],
    ['<!---> All checks passed.', 'All checks passed.'],
    ['| <!-- note --> Check | Status |\n|---|---|\n| Build | Passed |', 'Check Status Build Passed']
  ])('drops closed HTML comments from %j', (markdown, expected) => {
    expect(markdownPlainText(markdown)).toBe(expected)
  })

  it.each([
    ['`<!-- keep -->`', '<!-- keep -->'],
    ['`<!--` and `-->`', '<!-- and -->'],
    ['```html\n<!-- keep -->\n```', '<!-- keep -->'],
    ['Example:\n\n    <!-- keep -->\n\nDone', 'Example: <!-- keep --> Done'],
    ['\\<!-- keep -->', '<!-- keep -->'],
    ['<!-- unclosed\nAll checks passed.', '<!-- unclosed All checks passed.']
  ])('preserves literal comments in %j', (markdown, expected) => {
    expect(markdownPlainText(markdown)).toBe(expected)
  })
})

describe('markdownPlainText HTML entities', () => {
  it('decodes prose and labels once without turning the result into markup', () => {
    expect(
      markdownPlainText(
        '**A &amp; B** &mdash; &#42;literal&#x2a; <https://a.test|*R&amp;D* `&amp;` &amp;lt;>'
      )
    ).toBe('A & B — *literal* *R&D* `&amp;` &lt;')
  })

  it('keeps literal references in escapes, code and link addresses', () => {
    expect(
      markdownPlainText(
        'A &amp; \\&amp; `&amp;` **https://[::1]/(a)?items[0]=one&amp;b=2**(R&amp;D notes)\n```html\n&amp;\n```'
      )
    ).toBe('A & &amp; &amp; https://[::1]/(a)?items[0]=one&amp;b=2(R&D notes) &amp;')
  })

  it('keeps Markdown digit limits and invalid characters separate from HTML decoding', () => {
    const text = '&#00000065; &#x0000042; &#128; &#xE000;0&#57345;'
    expect(markdownPlainText(text)).toBe('&#00000065; &#x0000042; \ufffd &#xE000;0&#57345;')
    expect(decodeHtmlEntities(text)).toBe('A B € \ue0000\ue001')
  })
})

describe('markdownPlainText wrapped list items', () => {
  it('strips inline formatting across wrapped list lines without crossing block boundaries', () => {
    expect(markdownPlainText('- Fix **Windows path\n  parsing** and `cli\n  flags` in chat')).toBe(
      'Fix Windows path parsing and cli flags in chat'
    )
    expect(
      markdownPlainText(
        '1. Fix ~~old\n   bug~~ here\n- [ ] Check _italic\n  note_\n> - Quoted **bold\n>   text**'
      )
    ).toBe('Fix old bug here Check italic note Quoted bold text')
    expect(
      markdownPlainText('- *unclosed\n- second*\n- # Heading **open\n  tail**\n- item\n---')
    ).toBe('*unclosed second* Heading **open tail** item')
    expect(markdownPlainText('- item\n===')).toBe('item ===')
    expect(markdownPlainText('- **bold\n===\ntext**')).toBe('bold === text')
  })

  it('strips wrapped link destinations and reference links inside list items', () => {
    expect(markdownPlainText('- Check [PR\n  status](https://example.com/123)')).toBe(
      'Check PR status'
    )
    expect(
      markdownPlainText('- See [release\n  notes][rel]\n\n[rel]: https://example.com/notes')
    ).toBe('See release notes')
  })
})
