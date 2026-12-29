import { describe, expect, it } from 'vitest'
import { isSameUncHost, normalizeUncHostKey } from './unc-host'

describe('isSameUncHost', () => {
  it('matches equivalent valid UNC hosts case-insensitively and across punycode', () => {
    expect(isSameUncHost('FILESERVER', 'fileserver')).toBe(true)
    expect(isSameUncHost('  FileServer  ', 'fileserver')).toBe(true)
    expect(isSameUncHost('fileserver@SSL', 'FILESERVER@ssl')).toBe(true)
    expect(isSameUncHost('café.local', 'xn--caf-dma.local')).toBe(true)
  })

  it('rejects distinct valid hosts and missing values', () => {
    expect(isSameUncHost('server-a', 'server-b')).toBe(false)
    expect(isSameUncHost('server-a', '@invalid')).toBe(false)
    expect(isSameUncHost('@invalid', 'server-a')).toBe(false)
    expect(isSameUncHost('', '')).toBe(false)
    expect(isSameUncHost(null, undefined)).toBe(false)
  })

  it('returns false when both inputs fail UNC host canonicalization', () => {
    expect(normalizeUncHostKey('   ')).toBe('')
    expect(normalizeUncHostKey('@evil')).toBe('')
    expect(isSameUncHost('   ', '@evil')).toBe(false)
    expect(isSameUncHost('   ', '   ')).toBe(false)
    expect(isSameUncHost('@evil', '@evil')).toBe(false)
    expect(isSameUncHost('bad?host', 'other#host')).toBe(false)
    expect(isSameUncHost('a/b', 'c\\d')).toBe(false)
    expect(isSameUncHost('bad\u202ehost', 'bad\u202ehost')).toBe(false)
  })
})
