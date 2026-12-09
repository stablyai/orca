// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import { clipboardEventHasRealText } from './native-chat-clipboard-event'

function paste(text: string, fileNames: string[], fileType = 'image/png', html = '') {
  const files = fileNames.map((name) => ({ name }))
  return {
    clipboardData: {
      items: files.map((file) => ({ type: fileType, getAsFile: () => file })),
      files,
      getData: (format: string) =>
        format === 'text/plain' ? text : format === 'text/html' ? html : ''
    }
  }
}

it('treats text beyond copied-file labels as real text', () => {
  expect(clipboardEventHasRealText(paste('Q1\t42', ['image.png']))).toBe(true)
  expect(clipboardEventHasRealText(paste('', ['image.png']))).toBe(false)
  expect(clipboardEventHasRealText(paste('shot.png', ['shot.png']))).toBe(false)
  expect(clipboardEventHasRealText(paste('shot.png\nrow', ['shot.png']))).toBe(true)
})

it("treats a copied image's own http(s) URL as its label", () => {
  const url = 'https://example.com/cat.png?size=2&dpr=1'
  const copyImage = (text: string, src = url, files = ['image.png'], type = 'image/png') =>
    paste(text, files, type, `<img src="${src.replace('&', '&amp;')}" alt="cat">`)
  expect(clipboardEventHasRealText(copyImage(url))).toBe(false)
  expect(clipboardEventHasRealText(copyImage(`${url}\r\n`))).toBe(false)
  const httpUrl = 'http://example.com/cat.png'
  expect(clipboardEventHasRealText(copyImage(httpUrl, httpUrl))).toBe(false)
  expect(clipboardEventHasRealText(copyImage(url, url, ['a.png', 'b.png']))).toBe(true)
  expect(clipboardEventHasRealText(copyImage(url, url, ['notes.pdf'], 'application/pdf'))).toBe(
    true
  )
  expect(clipboardEventHasRealText(copyImage(url, url, []))).toBe(true)
  expect(clipboardEventHasRealText(copyImage(`${url}\nQ1\t42`))).toBe(true)
  expect(clipboardEventHasRealText(copyImage(`see ${url}`))).toBe(true)
  const ftpUrl = 'ftp://example.com/cat.png'
  expect(clipboardEventHasRealText(copyImage(ftpUrl, ftpUrl))).toBe(true)
  expect(clipboardEventHasRealText(copyImage(url, 'https://example.com/other.png'))).toBe(true)
  expect(clipboardEventHasRealText(paste(url, ['image.png']))).toBe(true)
  const spreadsheetCell = `<table><tr><td><a href="${url}">${url}</a></td></tr></table>`
  expect(clipboardEventHasRealText(paste(url, ['image.png'], 'image/png', spreadsheetCell))).toBe(
    true
  )
})
