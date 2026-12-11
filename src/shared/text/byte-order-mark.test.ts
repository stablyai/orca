import { describe, expect, it } from 'vitest'
import { decodeTextWithByteOrderMark, hasUtf16ByteOrderMark } from './byte-order-mark'

describe('hasUtf16ByteOrderMark', () => {
  it.each([
    ['UTF-16LE', 'fffe4100', true],
    ['UTF-16BE', 'feff0041', true],
    ['UTF-32LE', 'fffe000041000000', false],
    ['UTF-32BE', '0000feff00000041', false],
    ['UTF-8 with a BOM', 'efbbbf41', false],
    ['NUL bytes without a BOM', '41000042', false]
  ])('%s: %s', (_encoding, hex, expected) => {
    expect(hasUtf16ByteOrderMark(Buffer.from(hex, 'hex'))).toBe(expected)
  })
})

describe('decodeTextWithByteOrderMark', () => {
  it.each([
    ['UTF-16LE', 'fffee8553dd842de'],
    ['UTF-16BE', 'feff55e8d83dde42'],
    ['UTF-8 with a BOM', 'efbbbfe597a8f09f9982'],
    ['UTF-8', 'e597a8f09f9982']
  ])('decodes %s and drops its BOM', (_encoding, hex) => {
    expect(decodeTextWithByteOrderMark(Buffer.from(hex, 'hex'))).toBe('嗨🙂')
  })

  it.each(['fffe000041000000', '0000feff00000041'])(
    'refuses UTF-32 (%s) rather than reading it as UTF-16',
    (hex) => {
      expect(decodeTextWithByteOrderMark(Buffer.from(hex, 'hex'))).toBeUndefined()
    }
  )
})
