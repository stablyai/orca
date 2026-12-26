import { describe, expect, it } from 'vitest'
import { splitLongMarkdown } from './long-markdown-chunks'

const item = (n: number) =>
  `- [file-${n}.json](https://example.com/files/${n}), saved to \`/tmp/${n}\``

describe('splitting a long message into pieces that render on their own', () => {
  it('keeps every character, and starts no piece inside a block or a continuation', () => {
    const markdown = [
      'Intro paragraph.',
      '',
      ...Array.from({ length: 40 }, (_, n) => item(n)),
      '  indented continuation of the last item',
      '```ts',
      ...Array.from({ length: 30 }, (_, n) => `const line${n} = ${n}`),
      '```',
      '$$',
      'x^2 + y^2',
      '$$',
      '| a | b |',
      '| - | - |',
      ...Array.from({ length: 20 }, (_, n) => `| ${n} | ${n * 2} |`),
      ...Array.from({ length: 40 }, (_, n) => item(100 + n)),
      'Closing line.'
    ].join('\n')

    const pieces = splitLongMarkdown(markdown, 200)

    expect(pieces.join('')).toBe(markdown)
    expect(pieces.length).toBeGreaterThan(5)
    let offset = 0
    for (const [index, piece] of pieces.entries()) {
      if (index === 0) {
        offset = piece.length
        continue
      }
      const before = markdown.slice(0, offset)
      const fences = before.split('\n').filter((line) => line.startsWith('```')).length
      const maths = before.split('\n').filter((line) => line === '$$').length
      expect(fences % 2, `piece at ${offset} starts inside a code block`).toBe(0)
      expect(maths % 2, `piece at ${offset} starts inside a math block`).toBe(0)
      expect(piece).not.toMatch(/^\s/)
      expect(before.endsWith('|\n') && piece.startsWith('|')).toBe(false)
      offset += piece.length
    }
  })

  it('leaves a message with nowhere to split whole', () => {
    const fenced = ['```', ...Array.from({ length: 50 }, (_, n) => `line ${n}`), '```'].join('\n')
    expect(splitLongMarkdown(fenced, 100)).toEqual([fenced])
  })
})
