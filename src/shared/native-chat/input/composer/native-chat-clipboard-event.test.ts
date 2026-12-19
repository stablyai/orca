import { describe, expect, it } from 'vitest'
import {
  clipboardEventPromptText,
  textOnlyLabelsCopiedFiles,
  type ClipboardEventDataLike
} from './native-chat-clipboard-event'

function pasteEvent(text: string, fileNames: string[]): ClipboardEventDataLike<{ name: string }> {
  return {
    clipboardData: {
      items: [],
      files: fileNames.map((name) => ({ name })),
      getData: (format) => (format === 'text/plain' ? text : '')
    }
  }
}

describe('textOnlyLabelsCopiedFiles', () => {
  it('recognizes file URLs with bare percent characters', () => {
    expect(textOnlyLabelsCopiedFiles('file:///home/user/100% done.png', ['100% done.png'])).toBe(
      true
    )
    expect(
      textOnlyLabelsCopiedFiles('file:///home/user/report%2050%.pdf', ['report 50%.pdf'])
    ).toBe(true)
    expect(textOnlyLabelsCopiedFiles('file:///home/user/discount%.txt', ['discount%.txt'])).toBe(
      true
    )
  })

  it('continues to recognize percent-encoded file URLs', () => {
    expect(
      textOnlyLabelsCopiedFiles('file:///home/user/100%25%20done.png', ['100% done.png'])
    ).toBe(true)
    expect(
      textOnlyLabelsCopiedFiles('file:///home/user/normal%20file.png', ['normal file.png'])
    ).toBe(true)
  })

  it('matches multiple copied file URLs with CRLF separators', () => {
    expect(
      textOnlyLabelsCopiedFiles('file:///home/user/50%.pdf\r\nfile:///home/user/my%20note.txt', [
        'my note.txt',
        '50%.pdf'
      ])
    ).toBe(true)
  })

  it('does not treat arbitrary prompt text or mismatched filenames as labels', () => {
    expect(textOnlyLabelsCopiedFiles('Please review 100% done.png', ['100% done.png'])).toBe(false)
    expect(textOnlyLabelsCopiedFiles('file:///home/user/other%20file.png', ['100% done.png'])).toBe(
      false
    )
  })
})

describe('clipboardEventPromptText', () => {
  it('suppresses copied file URL labels containing a bare percent when attaching files', () => {
    const event = pasteEvent('file:///home/user/report%2050%.pdf', ['report 50%.pdf'])
    expect(clipboardEventPromptText(event, true)).toBe('')
    expect(clipboardEventPromptText(event, false)).toBe('file:///home/user/report%2050%.pdf')
  })
})
