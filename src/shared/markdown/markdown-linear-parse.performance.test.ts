import * as wordsNoMath from '@pierre/words/no-math'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  LINEAR_PARSE_MIN_CHARS,
  markdownLinearHast,
  sanitizeLinearMarkdownHast
} from './markdown-linear-parse'
import { splitMarkdownLinearBlocks } from './markdown-stream-block-split'
import { nativeChatFindText } from '../native-chat/find/native-chat-find-text'

vi.mock('@pierre/words/no-math', { spy: true })

// Perf contract (PR #57377, STA-18626): oversized adversarial Markdown blocks must route through
// the linear parser across split, hast render, and host Find instead of stalling superlinearly in
// remark/micromark, while normal <=4,000-char blocks stay off the linear parser.
const TARGET_CHARS = 160_000

const ADVERSARIAL_SHAPES: readonly [name: string, seed: string][] = [
  ['AV.VVx', 'AV.VVx'],
  ['*x', '*x'],
  ['*a_b*', '*a_b* '],
  ['`x', '`x ']
]

function repeatToLength(seed: string, length: number): string {
  return seed.repeat(Math.ceil(length / seed.length)).slice(0, length)
}

beforeEach(() => {
  vi.mocked(wordsNoMath.renderToHtml).mockClear()
})

describe('STA-18626 linear markdown routing contract', () => {
  it.each(ADVERSARIAL_SHAPES)(
    'routes 160k %s through linear split, hast render, and host Find with exact call counts',
    async (_name, seed) => {
      const renderToHtmlSpy = vi.mocked(wordsNoMath.renderToHtml)
      const input = repeatToLength(seed, TARGET_CHARS)
      expect(input.length).toBe(TARGET_CHARS)
      expect(input.length).toBeGreaterThan(LINEAR_PARSE_MIN_CHARS)

      const blocks = splitMarkdownLinearBlocks(input)
      expect(blocks).toHaveLength(1)
      expect(blocks[0].text.length).toBe(TARGET_CHARS)
      expect(renderToHtmlSpy).toHaveBeenCalledTimes(0)

      const tree = sanitizeLinearMarkdownHast(markdownLinearHast(input))
      expect(tree.children.length).toBeGreaterThan(0)
      expect(renderToHtmlSpy).toHaveBeenCalledTimes(1)

      const findText = await nativeChatFindText(input)
      expect(findText.length).toBeGreaterThan(0)
      expect(renderToHtmlSpy).toHaveBeenCalledTimes(2)
    }
  )

  it('keeps <=4,000-char blocks and multi-block >4,000-char replies off the linear parser in host Find', async () => {
    const renderToHtmlSpy = vi.mocked(wordsNoMath.renderToHtml)
    const small = 'Normal **markdown** paragraph with `code`.'
    expect(small.length).toBeLessThanOrEqual(LINEAR_PARSE_MIN_CHARS)
    expect(await nativeChatFindText(small)).toContain('Normal')
    expect(renderToHtmlSpy).toHaveBeenCalledTimes(0)

    const multiBlock = [
      '```tsx\n<div>Hello</div>\nconst nonAlpha = /[^a-z]/g\n```',
      '$$\nE = mc^2\n$$',
      ...Array.from({ length: 15 }, (_, index) => `Paragraph ${index}: ${'word '.repeat(60)}`)
    ].join('\n\n')
    expect(multiBlock.length).toBeGreaterThan(LINEAR_PARSE_MIN_CHARS)
    expect(await nativeChatFindText(multiBlock)).toContain('Paragraph 14')
    expect(renderToHtmlSpy).toHaveBeenCalledTimes(0)
  })
})
