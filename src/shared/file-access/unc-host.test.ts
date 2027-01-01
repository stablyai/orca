import { describe, expect, it } from 'vitest'
import {
  extractUncShareHost,
  isSameUncHost,
  isWindowsDeviceNamespacePath,
  normalizeUncHostKey
} from './unc-host'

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

describe('extractUncShareHost and device-namespace guards', () => {
  it.each([
    ['\\\\fileserver\\share\\a.txt', 'fileserver'],
    ['//fileserver/share/a.txt', 'fileserver'],
    ['\\\\?\\UNC\\attacker.example\\share\\a.txt', 'attacker.example'],
    ['\\\\?\\UNC\\\\attacker.example\\share\\a.txt', 'attacker.example'],
    ['\\\\.\\UNC\\\\attacker.example\\share\\a.txt', 'attacker.example'],
    ['\\\\?\\GLOBALROOT\\Device\\Mup\\attacker.example\\share\\a.txt', 'attacker.example'],
    [
      '\\\\?\\GLOBALROOT\\Device\\LanmanRedirector\\;Z:0000000000012345\\attacker.example\\share\\a.txt',
      'attacker.example'
    ],
    [
      '\\\\?\\GLOBALROOT\\Device\\Mup\\;LanmanRedirector\\;Z:0\\attacker.example\\share',
      'attacker.example'
    ],
    [
      '\\\\.\\GLOBALROOT\\Device\\WebDavRedirector\\attacker.example@SSL\\share',
      'attacker.example@SSL'
    ],
    ['\\\\?\\GLOBALROOT\\??\\UNC\\attacker.example\\share', 'attacker.example'],
    ['/\\\\attacker.example\\share\\a.txt', 'attacker.example'],
    ['\\\\\\attacker.example\\share\\a.txt', 'attacker.example']
  ])('extracts remote host from %s', (path, expectedHost) => {
    expect(extractUncShareHost(path)).toBe(expectedHost)
  })

  it.each([
    '///etc/passwd',
    '/tmp/local.txt',
    '\\\\?\\C:\\Windows\\System32\\cmd.exe',
    '\\\\.\\pipe\\docker_engine',
    '\\\\wsl.localhost\\Ubuntu\\home\\dev',
    '\\\\?\\UNC\\wsl.localhost\\Ubuntu\\home\\dev',
    '\\\\?\\GLOBALROOT\\Device\\Mup\\wsl.localhost\\Ubuntu\\home\\dev'
  ])('returns null for non-remote-UNC path %s', (path) => {
    expect(extractUncShareHost(path)).toBeNull()
  })

  it('detects Windows NT device-namespace paths including repeated leading separators', () => {
    expect(isWindowsDeviceNamespacePath('\\\\?\\GLOBALROOT\\Device\\Mup\\a\\b')).toBe(true)
    expect(isWindowsDeviceNamespacePath('\\\\.\\pipe\\x')).toBe(true)
    expect(isWindowsDeviceNamespacePath('/\\\\?\\C:\\Windows\\win.ini')).toBe(true)
    expect(isWindowsDeviceNamespacePath('//?/UNC/a/b')).toBe(true)
    expect(isWindowsDeviceNamespacePath('/etc/passwd')).toBe(false)
    expect(isWindowsDeviceNamespacePath('\\\\fileserver\\share')).toBe(false)
  })
})
