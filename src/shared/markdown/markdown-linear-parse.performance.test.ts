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

// Perf contract (STA-18626): oversized adversarial Markdown blocks must route through the
// linear parser across split, hast render, and host Find instead of stalling superlinearly
// in remark/micromark (2.3s to >60s on 160k inputs when bypassed).
const TARGET_CHARS = 160_000
const MAX_LINEAR_STEP_MS = 2_000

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

describe('STA-18626 linear markdown scaling contract', () => {
  it.each(ADVERSARIAL_SHAPES)(
    'routes 160k %s through linear split, hast render, and host Find',
    (_name, seed) => {
      const renderToHtmlSpy = vi.mocked(wordsNoMath.renderToHtml)
      const input = repeatToLength(seed, TARGET_CHARS)
      expect(input.length).toBe(TARGET_CHARS)
      expect(input.length).toBeGreaterThan(LINEAR_PARSE_MIN_CHARS)

      const splitStart = performance.now()
      const blocks = splitMarkdownLinearBlocks(input)
      const splitMs = performance.now() - splitStart
      expect(blocks).toHaveLength(1)
      expect(blocks[0].text.length).toBe(TARGET_CHARS)
      expect(renderToHtmlSpy).toHaveBeenCalledTimes(0)
      expect(splitMs).toBeLessThan(MAX_LINEAR_STEP_MS)

      const renderStart = performance.now()
      const tree = sanitizeLinearMarkdownHast(markdownLinearHast(input))
      const renderMs = performance.now() - renderStart
      expect(tree.children.length).toBeGreaterThan(0)
      expect(renderToHtmlSpy).toHaveBeenCalledTimes(1)
      expect(renderMs).toBeLessThan(MAX_LINEAR_STEP_MS)

      const findStart = performance.now()
      const findText = nativeChatFindText(input)
      const findMs = performance.now() - findStart
      expect(findText.length).toBeGreaterThan(0)
      expect(renderToHtmlSpy).toHaveBeenCalledTimes(2)
      expect(findMs).toBeLessThan(MAX_LINEAR_STEP_MS)
    }
  )

  it('keeps blocks at or below 4,000 chars off the linear parser in host Find', () => {
    const renderToHtmlSpy = vi.mocked(wordsNoMath.renderToHtml)
    const small = 'Normal **markdown** paragraph with `code`.'
    expect(small.length).toBeLessThanOrEqual(LINEAR_PARSE_MIN_CHARS)

    expect(nativeChatFindText(small)).toContain('Normal')
    expect(renderToHtmlSpy).toHaveBeenCalledTimes(0)
  })
})
