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

  it('refuses a NUL-terminated name beyond the path cap in one chunk', () => {
    const errors: Error[] = []
    const decoder = new RipgrepFilenameDecoder((error) => errors.push(error))
    expect(decoder.decode(overlongNameChunk())).toBeNull()
    expect(errors.map((error) => error.message)).toEqual([
      'File listing contains a filename that is too long'
    ])
  })

  it('refuses a later overlong name in a chunk that starts with a legal name', () => {
    // Why: the cap must apply to every completed name, not only the first one in the block.
    const errors: Error[] = []
    const decoder = new RipgrepFilenameDecoder((error) => errors.push(error))
    expect(decoder.decode(Buffer.concat([Buffer.from('ok\0'), overlongNameChunk()]))).toBeNull()
    expect(errors).toHaveLength(1)
  })

  it('refuses a name completed across chunks beyond the path cap', () => {
    const errors: Error[] = []
    const decoder = new RipgrepFilenameDecoder((error) => errors.push(error))
    // 64 KiB - 1 pending bytes pass the no-NUL branch; the next chunk completes one byte too many.
    expect(decoder.decode(Buffer.alloc(FILE_INVENTORY_MAX_PATH_BYTES - 1, 0x61))).toBe('')
    expect(decoder.decode(Buffer.from('bb\0'))).toBeNull()
    expect(errors[0]?.message).toContain('too long')
  })

  it('refuses an overlong unterminated suffix after a NUL in the same chunk', () => {
    const errors: Error[] = []
    const decoder = new RipgrepFilenameDecoder((error) => errors.push(error))
    expect(decoder.decode(Buffer.concat([Buffer.from('ok\0'), overlongName()]))).toBeNull()
    expect(errors).toHaveLength(1)
    expect(decoder.finish()).toBe('')
  })

  it('accepts names exactly at the path cap in one chunk and across chunks', () => {
    const exact = Buffer.alloc(FILE_INVENTORY_MAX_PATH_BYTES, 0x61)
    expect(new RipgrepFilenameDecoder().decode(Buffer.concat([exact, Buffer.from([0])]))).toBe(
      `${exact.toString()}\0`
    )
    const decoder = new RipgrepFilenameDecoder()
    expect(decoder.decode(Buffer.alloc(FILE_INVENTORY_MAX_PATH_BYTES - 1, 0x61))).toBe('')
    expect(decoder.decode(Buffer.from('b\0'))).toBe(
      `${'a'.repeat(FILE_INVENTORY_MAX_PATH_BYTES - 1)}b\0`
    )
  })

  it('keeps legal names around a name completed at the chunk boundary', () => {
    const errors: Error[] = []
    const decoder = new RipgrepFilenameDecoder((error) => errors.push(error))
    const splitName = `${'a'.repeat(FILE_INVENTORY_MAX_PATH_BYTES - 2)}b`
    expect(decoder.decode(Buffer.from(`first\0${splitName.slice(0, -1)}`))).toBe('first\0')
    expect(decoder.decode(Buffer.from(`${splitName.slice(-1)}\0last\0`))).toBe(
      `${splitName}\0last\0`
    )
    expect(errors).toEqual([])
  })

  it('counts UTF-8 bytes for a name split at the path cap', () => {
    const exact = Buffer.from('é'.repeat(FILE_INVENTORY_MAX_PATH_BYTES / 2))
    expect(exact).toHaveLength(FILE_INVENTORY_MAX_PATH_BYTES)
    const decoder = new RipgrepFilenameDecoder()
    // Split the final two-byte scalar: the name is exactly at the cap, so it must still decode.
    expect(decoder.decode(exact.subarray(0, FILE_INVENTORY_MAX_PATH_BYTES - 1))).toBe('')
    expect(decoder.decode(Buffer.concat([exact.subarray(-1), Buffer.from([0])]))).toBe(
      `${exact.toString()}\0`
    )

    const errors: Error[] = []
    const overlong = new RipgrepFilenameDecoder((error) => errors.push(error))
    const tooLong = Buffer.from('é'.repeat(FILE_INVENTORY_MAX_PATH_BYTES / 2 + 1))
    expect(tooLong).toHaveLength(FILE_INVENTORY_MAX_PATH_BYTES + 2)
    expect(overlong.decode(tooLong.subarray(0, FILE_INVENTORY_MAX_PATH_BYTES))).toBe('')
    expect(
      overlong.decode(
        Buffer.concat([tooLong.subarray(FILE_INVENTORY_MAX_PATH_BYTES), Buffer.from([0])])
      )
    ).toBeNull()
    expect(errors[0]?.message).toContain('too long')
  })

  it('accepts a large chunk whose many short names exceed the cap only in total', () => {
    const chunk = Buffer.from('ab\0'.repeat(2 * FILE_INVENTORY_MAX_PATH_BYTES))
    expect(new RipgrepFilenameDecoder().decode(chunk)).toBe(chunk.toString())
  })

  it('applies the cap the same way for any chunk split of one stream', () => {
    const exactName = Buffer.alloc(FILE_INVENTORY_MAX_PATH_BYTES, 0x62)
    const legal = Buffer.concat([Buffer.from('a.txt\0'), exactName, Buffer.from('\0c.txt\0')])
    const expected = `a.txt\0${exactName.toString()}\0c.txt\0`
    const splits = [
      1,
      7,
      4096,
      FILE_INVENTORY_MAX_PATH_BYTES - 1,
      FILE_INVENTORY_MAX_PATH_BYTES,
      FILE_INVENTORY_MAX_PATH_BYTES + 1,
      legal.length
    ]

    for (const size of splits) {
      const decoder = new RipgrepFilenameDecoder()
      let decoded = ''
      for (let offset = 0; offset < legal.length; offset += size) {
        decoded += decoder.decode(legal.subarray(offset, offset + size)) ?? ''
      }
      decoded += decoder.finish() ?? ''
      expect(decoded, `legal stream at chunk size ${size}`).toBe(expected)
    }

    const overlong = Buffer.concat([
      Buffer.from('a.txt\0'),
      Buffer.alloc(FILE_INVENTORY_MAX_PATH_BYTES + 1, 0x62),
      Buffer.from('\0c.txt\0')
    ])
    for (const size of splits) {
      const errors: Error[] = []
      const decoder = new RipgrepFilenameDecoder((error) => errors.push(error))
      let decoded = ''
      for (let offset = 0; offset < overlong.length; offset += size) {
        decoded += decoder.decode(overlong.subarray(offset, offset + size)) ?? ''
      }
      decoded += decoder.finish() ?? ''
      expect(errors, `overlong stream at chunk size ${size}`).toHaveLength(1)
      for (const name of decoded.split('\0')) {
        expect(Buffer.byteLength(name), `emitted name at chunk size ${size}`).toBeLessThanOrEqual(
          FILE_INVENTORY_MAX_PATH_BYTES
        )
      }
    }
  })
})

function overlongName(): Buffer {
  return Buffer.alloc(FILE_INVENTORY_MAX_PATH_BYTES + 1, 0x61)
}

function overlongNameChunk(): Buffer {
  return Buffer.concat([overlongName(), Buffer.from([0])])
}

it('refuses literal WSL backslashes only when Windows translation is required', () => {
  const errors: Error[] = []
  const decoder = new RipgrepFilenameDecoder((error) => errors.push(error), true)
  expect(decoder.decode(Buffer.from('./a\\b.txt\0'))).toBeNull()
  expect(errors[0]?.message).toContain('WSL filenames containing a backslash')
  expect(new RipgrepFilenameDecoder().decode(Buffer.from('./a\\b.txt\0'))).toBe('./a\\b.txt\0')
})
