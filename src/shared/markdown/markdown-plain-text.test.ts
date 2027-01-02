import { describe, expect, it } from 'vitest'
import { decodeHtmlEntities } from '../text/html-entities'
import { markdownPlainText } from './markdown-plain-text'

it('resolves reference links with no space after the definition colon', () => {
  const source = 'Read [the guide][doc].\n\n[doc]:https://example.org/guide'
  expect(markdownPlainText(source)).toBe('Read the guide.')
  expect(markdownPlainText('[docs][]\n\n[docs]:/help', { isWholeSource: true })).toBe('docs')
})

it('resolves shortcut references only when they are defined', () => {
  const source =
    'Read [Guide], ![Logo], [TODO], [^1] and [Guide][missing].\n\n[guide]: /g\n[logo]: /l.png\n[^1]: /n'
  expect(markdownPlainText(source)).toBe('Read Guide, Logo, [TODO], [^1] and [Guide][missing].')
})

// Why: a defined `[0]` was resolved inside an address, so the preview showed a different address.
it.each([
  'https://example.org/?items[0]=a',
  'https://example.org/[0]/a',
  'http://[::1]/',
  'http://[::1]:8080/[0]/a?b[1]=c&d[0]=e',
  'https://example.org/?a![0]',
  'https://example.org/?a[0][]=1',
  'https://example.org/?a[0][1]=1',
  'https://example.org/[0](x)/b',
  'https://example.org/?a_[0]=1',
  'https://example.org/?a[0]=b_&c[1]=2'
])('keeps defined labels inside the bare address %s', (url) => {
  const defs = '\n\n[0]: /a\n[1]: /b\n[::1]: /c\n[guide]: /g'
  expect(markdownPlainText(`See ${url} then [Guide].${defs}`)).toBe(`See ${url} then Guide.`)
})

it('resolves links that directly follow an emphasized address', () => {
  const defs = '\n\n[0]: /a\n[guide]: /g'
  expect(markdownPlainText(`**https://example.org/?a[0]=1**[Guide]${defs}`)).toBe(
    'https://example.org/?a[0]=1Guide'
  )
  expect(markdownPlainText(`_**https://example.org/[0]**[Guide](/g)_${defs}`)).toBe(
    'https://example.org/[0]Guide'
  )
})

it.each([
  ['https://e.org/[User Guide]', 'https://e.org/User Guide'],
  ['https://e.org/[docs](/x "Title")', 'https://e.org/docs'],
  ['https://e.org/_[User Guide](/x)', 'https://e.org/_User Guide']
])('resolves the link in %s, which runs past the address', (source, expected) => {
  expect(markdownPlainText(`${source}\n\n[user guide]: /g`)).toBe(expected)
})

it.each([
  ['*https://e.org/?a=*[Guide]', 'https://e.org/?a=Guide'],
  ['**https://e.org/?a=**[Guide]&amp;', 'https://e.org/?a=Guide&'],
  ['**https://e.org/?a=**[Guide]&amp;.', 'https://e.org/?a=Guide&.'],
  ['**https://e.org/?a=**[Guide](/g)&amp;more', 'https://e.org/?a=Guide&more'],
  ['**https://e.org/?a=**[Guide](/g)&amp;b=1&amp;more', 'https://e.org/?a=Guide&b=1&more'],
  ['**https://e.org/?a=**[Guide]*x*', 'https://e.org/?a=Guidex'],
  ['*https://e.org/[0]/*a**[Guide]', 'https://e.org/[0]/aGuide'],
  ['**https://e.org/[0]**&amp;_[Guide]_', 'https://e.org/[0]&Guide']
])('ends the emphasized address and resolves what follows in %s', (source, expected) => {
  expect(markdownPlainText(`${source}\n\n[0]: /a\n[guide]: /g`)).toBe(expected)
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

  it('keeps query separators when a mark does not end the address', () => {
    const url = 'https://e.org/?a=_[0]=1&amp;b=2'
    expect(markdownPlainText(`${url}\n\n[0]: /a`)).toBe(url)
    expect(markdownPlainText(`**${url}**\n\n[0]: /a`)).toBe(url)
  })

  it('decodes prose in parentheses after a mark that follows an address', () => {
    expect(markdownPlainText('https://e.org/_(R&amp;D notes)')).toBe('https://e.org/_(R&D notes)')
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
