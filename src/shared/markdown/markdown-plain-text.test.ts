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
  it.each([
    ['Fixed A &amp; B &mdash; ready.', 'Fixed A & B \u2014 ready.'],
    ['It&#39;s &quot;done&quot; &#x2192; shipped', 'It\'s "done" \u2192 shipped'],
    ['A&nbsp;B', 'A B'],
    ['[A &amp; B](https://example.com?x=1&amp=2)', 'A & B'],
    ['<https://example.com|A &amp; B>', 'A & B'],
    ['| A &amp; B | Check |\n|---|---|\n| C &lt; D | Passed |', 'A & B Check C < D Passed'],
    ['**A &amp; B** and &#42;literal&#42;', 'A & B and *literal*'],
    ['**https://a.test/(x**)', 'https://a.test/(x)'],
    ['**https://a.test/(x)**', 'https://a.test/(x)'],
    ['&amp;lt;tag&amp;gt;', '&lt;tag&gt;'],
    ['&AMP; &COPY; &REG; &rarr; &hellip;', '& © ® → …'],
    ['&#0; &#1; &#127; &#128;', '\ufffd \ufffd \ufffd \ufffd'],
    ['<https://example.com|A &AMP; &Amp;>', 'A & &Amp;']
  ])('decodes HTML entities in %j', (markdown, expected) => {
    expect(markdownPlainText(markdown)).toBe(expected)
  })

  it.each([
    ['`A &amp; B`', 'A &amp; B'],
    ['```html\nA &amp; B\n```', 'A &amp; B'],
    ['\\&amp;', '&amp;'],
    ['https://example.com/?a=1&copy=2', 'https://example.com/?a=1&copy=2'],
    ['https://a.test/(x)&amp;y=2', 'https://a.test/(x)&amp;y=2'],
    ['(see https://a.test/(x)&amp;y=2)', '(see https://a.test/(x)&amp;y=2)'],
    ['https://[::1]/?a=2&amp;x=1', 'https://[::1]/?a=2&amp;x=1'],
    [
      'https://example.com/?items[0]=one&amp;items[1]=two',
      'https://example.com/?items[0]=one&amp;items[1]=two'
    ],
    ['<https://example.com/?a=1&amp;b=2>', 'https://example.com/?a=1&amp;b=2'],
    ['&notanentity; &Amp; and a & b;', '&notanentity; &Amp; and a & b;']
  ])('preserves literal entities in %j', (markdown, expected) => {
    expect(markdownPlainText(markdown)).toBe(expected)
  })

  it('keeps non-strict HTML numeric decoding unlimited for HTML callers', () => {
    expect(decodeHtmlEntities('Priority &#00000065; &#x0000042; &#12345678;')).toBe(
      'Priority A B \ufffd'
    )
    expect(decodeHtmlEntities('&#00000065; &#x0000042;', true)).toBe('&#00000065; &#x0000042;')
  })
})
