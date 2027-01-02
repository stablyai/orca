import { expect, it } from 'vitest'
import { markdownPlainLine } from './markdown-plain-line'

it('reads an escaped Markdown mark as its character instead of dropping it', () => {
  expect(markdownPlainLine(String.raw`Use \*literal\* here`)).toBe('Use *literal* here')
  expect(markdownPlainLine(String.raw`a \_b\_ c`)).toBe('a _b_ c')
  expect(markdownPlainLine('\\`code\\` and \\# text')).toBe('`code` and # text')
  expect(markdownPlainLine(String.raw`price \$5`)).toBe('price $5')
})

it('keeps Windows paths and globs when they mix backslashes with an escaped mark', () => {
  expect(markdownPlainLine(String.raw`C:\repo\*.ts`)).toBe(String.raw`C:\repo\*.ts`)
  expect(markdownPlainLine(String.raw`\\server\share\*.ts`)).toBe(String.raw`\\server\share\*.ts`)
  expect(markdownPlainLine(String.raw`D:\a\*.ts and \*emphasis\*`)).toBe(
    String.raw`D:\a\*.ts and *emphasis*`
  )
})
