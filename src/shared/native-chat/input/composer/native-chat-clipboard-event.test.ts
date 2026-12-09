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

it('gives an image paste way to real text in a text field but not to a bare image or a file copy', () => {
  expect(clipboardEventImageYieldsToText(paste('Q1\t42', ['image.png']), true)).toBe(true)
  expect(clipboardEventImageYieldsToText(paste('Q1\t42', ['image.png']), false)).toBe(false)
  expect(clipboardEventImageYieldsToText(paste('', ['image.png']), true)).toBe(false)
  expect(clipboardEventImageYieldsToText(paste('shot.png', ['shot.png']), true)).toBe(false)
  const largeText = `shot.png\n${'row\n'.repeat(500_000)}`
  expect(clipboardEventImageYieldsToText(paste(largeText, ['shot.png']), true)).toBe(true)
})
