import { describe, expect, it } from 'vitest'
import { formatBytes } from './format-bytes'

describe('formatBytes', () => {
  it('carries rounding into the next unit and precision band', () => {
    expect(formatBytes(1023.6)).toBe('1.00 KB')
    expect(formatBytes(1024 * 1024 - 1)).toBe('1.00 MB')
    expect(formatBytes(1024 ** 3 - 1)).toBe('1.00 GB')
    expect(formatBytes(10239)).toBe('10.0 KB')
    expect(formatBytes(1536)).toBe('1.50 KB')
    expect(formatBytes(512)).toBe('512 B')
  })
})
