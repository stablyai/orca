import { describe, expect, it } from 'vitest'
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
