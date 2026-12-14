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

  it('rounds every unit up or down when asked, and keeps exact tenths', () => {
    expect(formatFileSize(1536 + 1, 'up')).toBe('2 KB')
    expect(formatFileSize(2047, 'down')).toBe('1 KB')
    expect(formatFileSize(956 * 1024 ** 2 + 40_000, 'up')).toBe('956.1 MB')
    expect(formatFileSize(956 * 1024 ** 2 + 40_000)).toBe('956.0 MB')
    expect(formatFileSize(1024 ** 3 - 1, 'up')).toBe('1.0 GB')
    expect(formatFileSize(1024 ** 3 - 1, 'down')).toBe('1023.9 MB')
    expect(formatFileSize(2 * 1024 ** 3, 'up')).toBe('2.0 GB')
    expect(formatFileSize(2 * 1024 ** 3 + 1, 'up')).toBe('2.1 GB')
    expect(formatFileSize(3 * 1024 ** 3, 'down')).toBe('3.0 GB')
  })
})
