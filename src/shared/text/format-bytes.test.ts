import { describe, expect, it } from 'vitest'
import { formatBytes, formatBytesOneDecimal, formatFileSize } from './format-bytes'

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

describe('formatBytesOneDecimal', () => {
  it('switches to MB once the printed KB would read 1024.0', () => {
    expect(formatBytesOneDecimal(1023)).toBe('1023 B')
    expect(formatBytesOneDecimal(1047553)).toBe('1023.0 KB')
    expect(formatBytesOneDecimal(1048524)).toBe('1023.9 KB')
    expect(formatBytesOneDecimal(1048525)).toBe('1.0 MB')
    expect(formatBytesOneDecimal(1048575)).toBe('1.0 MB')
    expect(formatBytesOneDecimal(1048576)).toBe('1.0 MB')
  })

  it('carries into GB and TB once the printed value would read 1024.0', () => {
    expect(formatBytesOneDecimal(1_073_689_395)).toBe('1023.9 MB')
    expect(formatBytesOneDecimal(1024 ** 3 - 1)).toBe('1.0 GB')
    expect(formatBytesOneDecimal(1.5 * 1024 ** 3)).toBe('1.5 GB')
    expect(formatBytesOneDecimal(1024 ** 4 - 1)).toBe('1.0 TB')
  })
})

describe('formatFileSize', () => {
  it('carries into GB and TB once the printed value would read 1024.0', () => {
    expect(formatFileSize(1024 ** 3 - 1)).toBe('1.0 GB')
    expect(formatFileSize(1.5 * 1024 ** 3)).toBe('1.5 GB')
    expect(formatFileSize(1024 ** 4 - 1)).toBe('1.0 TB')
  })
})
