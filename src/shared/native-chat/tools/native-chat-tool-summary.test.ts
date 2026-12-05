import { describe, expect, it } from 'vitest'
import {
  briefToolArg,
  describeToolInput,
  summarizeToolInput,
  truncateToolDetail
} from './native-chat-tool-summary'

const LONE_SURROGATE = /[\uD800-\uDFFF]/u

describe('summarizeToolInput', () => {
  it('ends before a split surrogate pair', () => {
    const prefix = `echo ${'a'.repeat(73)}`

    expect(summarizeToolInput(`${prefix}😀 tail`)).toBe(`${prefix}…`)
  })
})

describe('Gemini/agy spellings', () => {
  it('names the file a capitalised Path points at', () => {
    expect(describeToolInput({ Path: '/p/README.md', StartLine: 70, EndLine: 120 })).toBe(
      '/p/README.md'
    )
    expect(describeToolInput({ Path: '/p/build.py', Content: 'print(1)', Overwrite: true })).toBe(
      '/p/build.py'
    )
  })
})

describe('truncateToolDetail', () => {
  it('ends before a split surrogate pair', () => {
    const prefix = 'a'.repeat(3999)

    expect(truncateToolDetail(`${prefix}😀 tail`)).toBe(`${prefix}…`)
  })
})

describe('briefToolArg', () => {
  it('never leaves a lone surrogate when clipping at 28 code units', () => {
    const prefix = 'a'.repeat(27)

    expect(briefToolArg({ command: `${prefix}🟢 rest` })).toBe(prefix)
    expect(briefToolArg(`${prefix}🟢 rest`)).toBe(prefix)
  })
})

describe('describeToolInput', () => {
  it('never leaves a leading low surrogate when tail-clipping a long emoji path', () => {
    // 79-unit tail lands on the low surrogate of 🟢 when preceded by 2+ units and followed by 78 units with no slash.
    const longName = `🟢${'x'.repeat(78)}`
    const label = describeToolInput({ file_path: `/Users/me/Code Projects/${longName}` })

    expect(LONE_SURROGATE.test(label)).toBe(false)
    expect(label).toBe(`…${'x'.repeat(78)}`)
  })
})
