import { expect, it } from 'vitest'
import { clipboardEventHasRealText } from './native-chat-clipboard-event'

function paste(text: string, fileNames: string[], fileType = 'image/png') {
  const files = fileNames.map((name) => ({ name }))
  return {
    clipboardData: {
      items: files.map((file) => ({ type: fileType, getAsFile: () => file })),
      files,
      getData: (format: string) => (format === 'text/plain' ? text : '')
    }
  }
}

it('treats text beyond copied-file labels as real text', () => {
  expect(clipboardEventHasRealText(paste('Q1\t42', ['image.png']))).toBe(true)
  expect(clipboardEventHasRealText(paste('', ['image.png']))).toBe(false)
  expect(clipboardEventHasRealText(paste('shot.png', ['shot.png']))).toBe(false)
  expect(clipboardEventHasRealText(paste('shot.png\nrow', ['shot.png']))).toBe(true)
})

it("treats one copied image's http(s) URL as its label", () => {
  const url = 'https://example.com/cat.png?size=2'
  expect(clipboardEventHasRealText(paste(url, ['image.png']))).toBe(false)
  expect(clipboardEventHasRealText(paste(`${url}\r\n`, ['image.png']))).toBe(false)
  expect(clipboardEventHasRealText(paste('http://example.com/cat.png', ['image.png']))).toBe(false)
  expect(clipboardEventHasRealText(paste(url, ['a.png', 'b.png']))).toBe(true)
  expect(clipboardEventHasRealText(paste(url, ['notes.pdf'], 'application/pdf'))).toBe(true)
  expect(clipboardEventHasRealText(paste(url, []))).toBe(true)
  expect(clipboardEventHasRealText(paste(`${url}\nQ1\t42`, ['image.png']))).toBe(true)
  expect(clipboardEventHasRealText(paste(`see ${url}`, ['image.png']))).toBe(true)
  expect(clipboardEventHasRealText(paste('ftp://example.com/cat.png', ['image.png']))).toBe(true)
})
