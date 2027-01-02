import { describe, expect, it } from 'vitest'
import { decodeHtmlEntities } from '../text/html-entities'
import { markdownPlainText } from './markdown-plain-text'

it('resolves reference links with no space after the definition colon', () => {
  const source = 'Read [the guide][doc].\n\n[doc]:https://example.org/guide'
  expect(markdownPlainText(source)).toBe('Read the guide.')
  expect(markdownPlainText('[docs][]\n\n[docs]:/help', { isWholeSource: true })).toBe('docs')
})

describe('markdownPlainText shortcut reference links', () => {
  it('resolves defined shortcut reference links and images', () => {
    const source = [
      'Read [Guide], [**API**], [API  Docs], ![Logo], and [Guide](not a url).',
      '',
      '[guide]: https://example.org/guide',
      '[**api**]: https://example.org/api',
      '[api docs]: https://example.org/docs',
      '[logo]: https://example.org/logo.png'
    ].join('\n')
    expect(markdownPlainText(source)).toBe('Read Guide, API, API Docs, Logo, and Guide(not a url).')
  })

  it('keeps undefined brackets and full-reference misses literal', () => {
    const source = [
      'Keep [TODO], [Guide][missing], and \\[Guide], resolve [Guide][unclosed.',
      '',
      '[guide]: https://example.org/guide'
    ].join('\n')
    expect(markdownPlainText(source)).toBe(
      'Keep [TODO], [Guide][missing], and [Guide], resolve Guide[unclosed.'
    )
  })
})

it('preserves quoted file patterns with wildcard extensions', () => {
  // Why: `"*.test.*"` was not held as a glob, so its two stars read as emphasis and the command lost them.
  expect(markdownPlainText('**Found** tests with rg -g "*.test.*"')).toBe(
    'Found tests with rg -g "*.test.*"'
  )
  expect(markdownPlainText('**Found** "*.my test.*"')).toBe('Found "*.my test.*"')
})

it('preserves wildcards in quoted file patterns with spaces alongside bold text', () => {
  // Why: a space inside the quotes stopped the glob from being held, so its stars read as bold.
  expect(markdownPlainText('**Passed** and "**/Generated Files/**"')).toBe(
    'Passed and "**/Generated Files/**"'
  )
})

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

describe('markdownPlainText GitHub alerts', () => {
  it.each([
    ['> [!WARNING]\n> Do not merge yet.', 'Do not merge yet.'],
    ['Summary\r\n\r\n> [!note]  \r\n> Tests **pass**.\r\n\r\nDone', 'Summary Tests pass. Done'],
    ['```sh\nls\n```\n\n> [!TIP]\n> one\n\n> [!CAUTION]\n> two', 'ls one two'],
    ['> [!NOTE]\n> body\n>\n> ---\n> after', 'body after'],
    ['> [!NOTE]\n> body\n>     ===', 'body'],
    ['> [!NOTE]\n> body\n> # Heading\n> ---', 'body Heading'],
    ['Summary\n> [!NOTE]\n> body', 'Summary body'],
    ['> [!NOTE]\n>\n> body', 'body']
  ])('drops the marker of an alert from %j', (markdown, expected) => {
    expect(markdownPlainText(markdown)).toBe(expected)
  })

  it.each([
    ['> [!TIP] Try the flag', '[!TIP] Try the flag'],
    ['> [!FOO]\n> body', '[!FOO] body'],
    ['> [!WARNING]', '[!WARNING]'],
    ['- item\n\n  > [!NOTE]\n  > body', 'item [!NOTE] body'],
    ['> text\n>\n> [!NOTE]\n> body', 'text [!NOTE] body'],
    ['> > [!NOTE]\n> > body', '[!NOTE] body'],
    ['```md\n\n> [!NOTE]\n> body\n```', '> [!NOTE] > body'],
    ['<pre>\n\n> [!NOTE]\n> body\n</pre>', '<pre> [!NOTE] body </pre>'],
    ['>     [!NOTE]\n> body', '[!NOTE] body'],
    ['> [!NOTE]\n> ---', '[!NOTE]'],
    ['> [!NOTE]\n> body\n> more\n> ===', '[!NOTE] body more'],
    ['> [!NOTE]\n>', '[!NOTE]']
  ])('keeps a marker that GitHub shows as text in %j', (markdown, expected) => {
    expect(markdownPlainText(markdown)).toBe(expected)
  })
})
