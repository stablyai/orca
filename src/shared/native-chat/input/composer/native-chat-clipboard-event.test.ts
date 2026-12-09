import { expect, it } from 'vitest'
import { clipboardEventHasRealText } from './native-chat-clipboard-event'

function paste(text: string, fileNames: string[]) {
  const files = fileNames.map((name) => ({ name }))
  return {
    clipboardData: {
      items: [],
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
