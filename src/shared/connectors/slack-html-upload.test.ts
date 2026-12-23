import { expect, it } from 'vitest'
import { slackHtmlUploadBytes } from './slack-html-upload'

const send = (page: string, name = 'page.html') =>
  slackHtmlUploadBytes(name, Buffer.from(page)).toString()

it('turns only line breaks before a "." inside <style> into spaces', () => {
  expect(
    send('<p>정원\n.v2 </p>\n<STYLE media="all">\n.v2 {}\r\n\r\n\t.text{}\nh1{}\n</STYLE>\n.end')
  ).toBe('<p>정원\n.v2 </p>\n<STYLE media="all"> .v2 {}    \t.text{}\nh1{}\n</STYLE>\n.end')
})

it.each([
  ['an escaped line break in a CSS string', '<style>a::after{content:"x\\\n.b"}</style>'],
  ['a script that writes a style', '<script>a = "<style>" // x\n.concat("</style>")</script>'],
  ['a pre that shows a style', '<pre><style>\n.a{}</style></pre>'],
  ['a commented-out style', '<!-- <style>\n.a{}</style> -->'],
  ['a style that never closes', '<style>\n.a{}\n<p>hi</p>'],
  ['an unclosed script before a style', '<script>\n<style>\n.a{}</style>']
])('leaves %s alone', (_, page) => {
  expect(send(page)).toBe(page)
})

it('leaves other files, other encodings and pages over 20 MB alone', () => {
  const page = '<style>\n.a{}</style>'
  expect(send(page, 'page.txt')).toBe(page)
  const latin1 = Buffer.from(`<p>caf\xe9</p>${page}`, 'latin1')
  expect(slackHtmlUploadBytes('page.html', latin1)).toBe(latin1)
  const large = Buffer.from(page.padEnd(20 * 1024 * 1024 + 1))
  expect(slackHtmlUploadBytes('page.html', large)).toBe(large)
})
