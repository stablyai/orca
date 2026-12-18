import { describe, expect, it } from 'vitest'
import {
  briefToolArg,
  createToolInputDisplay,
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

  it('names the first file a bare apply_patch envelope edits', () => {
    const patch = [
      '*** Begin Patch',
      '*** Add File: C:\\r\\plan.md',
      '+# Plan',
      '*** Update File: C:\\r\\notes.md',
      '@@',
      '-old',
      '+new',
      '*** End Patch'
    ].join('\r\n')

    expect(describeToolInput(patch)).toBe('C:\\r\\plan.md')
    expect(createToolInputDisplay(patch)).toMatchObject({
      label: 'C:\\r\\plan.md',
      filePath: 'C:\\r\\plan.md',
      hasDetail: true
    })
  })

  it('keeps a string without a whole envelope as its own label', () => {
    expect(describeToolInput('*** Begin Patch\n*** Add File: a.md\n+x')).toBe(
      '*** Begin Patch *** Add File: a.md +x'
    )
  })

  it('keeps the label of a string that only quotes an envelope', () => {
    const heredoc =
      "apply_patch <<'EOF'\n*** Begin Patch\n*** Add File: a.md\n+x\n*** End Patch\nEOF"
    expect(describeToolInput(heredoc)).toBe(
      "apply_patch <<'EOF' *** Begin Patch *** Add File: a.md +x *** End Patch EOF"
    )
    expect(createToolInputDisplay(heredoc).filePath).toBeNull()
  })
})
