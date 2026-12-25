import { afterEach, describe, expect, it, vi } from 'vitest'
import { FILE_INVENTORY_MAX_PATH_BYTES } from '../file-listing/file-inventory-budget'
import { RipgrepFilenameDecoder } from './ripgrep-filename-decoder'

describe('ripgrep filename decoding', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('preserves split scalars, BOMs and literal replacement characters', () => {
    const decoder = new RipgrepFilenameDecoder()
    const text = '\uFEFF日本語😀\uFFFD\0'
    let decoded = ''
    for (const byte of Buffer.from(text)) {
      decoded += decoder.decode(Buffer.from([byte]))
    }
    decoder.finish()
    expect(decoded).toBe(text)
  })

  it('skips only a name that is not valid UTF-8, even when split across chunks', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const errors: Error[] = []
    const decoder = new RipgrepFilenameDecoder((error) => errors.push(error))
    const chunks = [Buffer.from('a.txt\0caf'), Buffer.from('\xe9.txt\0b.txt\0', 'latin1')]
    const decoded = chunks.map((chunk) => decoder.decode(chunk)).join('') + decoder.finish()
    expect(decoded).toBe('a.txt\0b.txt\0')
    expect(errors).toEqual([])
  })

  it('returns an unterminated final name and drops a truncated scalar at EOF', () => {
    const decoder = new RipgrepFilenameDecoder()
    expect(decoder.decode(Buffer.from('a.txt\0b.txt'))).toBe('a.txt\0')
    expect(decoder.finish()).toBe('b.txt')
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const truncated = new RipgrepFilenameDecoder()
    expect(truncated.decode(Buffer.from([0x61, 0, 0xf0, 0x9f]))).toBe('a\0')
    expect(truncated.finish()).toBe('')
  })

  it('refuses an unterminated name beyond the path cap', () => {
    const errors: Error[] = []
    const decoder = new RipgrepFilenameDecoder((error) => errors.push(error))
    expect(decoder.decode(Buffer.alloc(FILE_INVENTORY_MAX_PATH_BYTES, 0x61))).toBe('')
    expect(decoder.decode(Buffer.from('a'))).toBeNull()
    expect(errors[0]?.message).toContain('too long')
  })
})

it('refuses literal WSL backslashes only when Windows translation is required', () => {
  const errors: Error[] = []
  const decoder = new RipgrepFilenameDecoder((error) => errors.push(error), true)
  expect(decoder.decode(Buffer.from('./a\\b.txt\0'))).toBeNull()
  expect(errors[0]?.message).toContain('WSL filenames containing a backslash')
  expect(new RipgrepFilenameDecoder().decode(Buffer.from('./a\\b.txt\0'))).toBe('./a\\b.txt\0')
})
