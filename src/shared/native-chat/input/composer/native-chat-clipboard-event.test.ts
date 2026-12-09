import { expect, it } from 'vitest'
import { clipboardEventImageYieldsToText } from './native-chat-clipboard-event'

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

it('gives an image paste way to real text but not to a bare image or a file copy', () => {
  expect(clipboardEventImageYieldsToText(paste('Q1\t42', ['image.png']))).toBe(true)
  expect(clipboardEventImageYieldsToText(paste('', ['image.png']))).toBe(false)
  expect(clipboardEventImageYieldsToText(paste('shot.png', ['shot.png']))).toBe(false)
})
