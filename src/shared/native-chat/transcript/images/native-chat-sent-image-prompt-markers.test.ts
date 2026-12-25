import { describe, expect, it } from 'vitest'
import {
  offsetSentImagePromptMarkers,
  promptMarkersToImageReferences,
  remapSentImagePromptMarkers,
  sentImagePromptMarkers,
  stripSentImagePromptMarkers
} from './native-chat-sent-image-prompt-markers'

describe('native-chat-sent-image-prompt-markers backtick protection', () => {
  it('protects markers inside matched inline code spans and strips markers after unmatched openers or paragraph breaks', () => {
    expect(stripSentImagePromptMarkers('see `[Image #1]` and [Image #1]', 1)).toBe(
      'see `[Image #1]` and'
    )
    expect(stripSentImagePromptMarkers('unmatched ` opener\n\n` [Image #1]', 1)).toBe(
      'unmatched ` opener\n\n`'
    )
    expect(stripSentImagePromptMarkers('see ``foo ` [Image #1] bar`` [Image #1]', 1)).toBe(
      'see ``foo ` [Image #1] bar``'
    )
  })

  it('stays linear on many unmatched backtick runs of distinct lengths', () => {
    const runs = Array.from({ length: 1500 }, (_, i) => '`'.repeat((i % 20) + 1)).join(' x ')
    const input = `${runs} [Image #1]`
    expect(stripSentImagePromptMarkers(input, 1)).toBe(runs)
  })

  it('collects offsets and replaces markers identically across fences, CRLF, inline code, and leading markers', () => {
    const sample =
      '[Image #1] `code [Image #2]`\r\n```\r\n[Image #1]\r\n```\r\n~~~\n[Image #2]\n~~~\nsee [Image #2] and [Image #9]'
    expect(sentImagePromptMarkers(sample)).toEqual([
      { number: 1, start: 0, end: 10 },
      { number: 2, start: sample.indexOf('see ') + 4, end: sample.indexOf('see ') + 14 },
      { number: 9, start: sample.lastIndexOf('[Image #9]'), end: sample.length }
    ])
    expect(stripSentImagePromptMarkers('[Image #1]', 1)).toBe('')
    expect(offsetSentImagePromptMarkers(sample, 2, 3)).toBe(
      '[Image #4] `code [Image #2]`\r\n```\r\n[Image #1]\r\n```\r\n~~~\n[Image #2]\n~~~\nsee [Image #5] and [Image #9]'
    )
    expect(remapSentImagePromptMarkers(sample, [null, 1])).toBe(
      '[Orca: image expired] `code [Image #2]`\r\n```\r\n[Image #1]\r\n```\r\n~~~\n[Image #2]\n~~~\nsee [Image #1] and [Image #9]'
    )
    expect(promptMarkersToImageReferences(sample, ['a', 'b'])).toBe(
      '[Image](orca-image:a) `code [Image #2]`\r\n```\r\n[Image #1]\r\n```\r\n~~~\n[Image #2]\n~~~\nsee [Image](orca-image:b) and [Image #9]'
    )
  })
})
