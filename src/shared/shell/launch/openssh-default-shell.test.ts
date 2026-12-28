import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  readOpenSshDefaultShell,
  resetOpenSshDefaultShellCacheForTests
} from './openssh-default-shell'

const { runProcessSync } = vi.hoisted(() => ({
  runProcessSync: vi.fn()
}))

vi.mock('@orca/process-host', () => ({ runProcessSync }))

const originalPlatform = process.platform

// Real CP936 (GBK) bytes emitted by reg.exe for "测试": 0xb2 0xe2 0xca 0xd4 (not valid UTF-8).
const CP936_TEST_SHELL_BYTES = Buffer.concat([
  Buffer.from(
    '\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\\OpenSSH\r\n    DefaultShell    REG_SZ    C:\\Users\\',
    'ascii'
  ),
  Buffer.from([0xb2, 0xe2, 0xca, 0xd4]),
  Buffer.from('\\pwsh.exe\r\n\r\n', 'ascii')
])

const OEMCP_936_RESULT = {
  code: 0,
  signal: null,
  stdout:
    '\r\nHKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Control\\Nls\\CodePage\r\n    OEMCP    REG_SZ    936\r\n\r\n',
  stderr: '',
  timedOut: false
}

describe('readOpenSshDefaultShell', () => {
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    resetOpenSshDefaultShellCacheForTests()
    runProcessSync.mockReset()
  })

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true })
    vi.restoreAllMocks()
  })

  it('decodes CP936 reg.exe output using the Windows OEM code page', () => {
    runProcessSync
      .mockReturnValueOnce({
        code: 0,
        signal: null,
        stdout: '',
        stdoutBytes: CP936_TEST_SHELL_BYTES,
        stderr: '',
        timedOut: false
      })
      .mockReturnValueOnce(OEMCP_936_RESULT)

    expect(readOpenSshDefaultShell()).toBe('C:\\Users\\测试\\pwsh.exe')
    expect(runProcessSync).toHaveBeenCalledTimes(2)
    expect(runProcessSync).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        args: ['query', 'HKLM\\SOFTWARE\\OpenSSH', '/v', 'DefaultShell'],
        captureStdoutAsBytes: true
      })
    )
    expect(runProcessSync).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        args: ['query', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Nls\\CodePage', '/v', 'OEMCP']
      })
    )
  })

  it('decodes ASCII and chcp 65001 UTF-8 output without querying OEMCP', () => {
    runProcessSync.mockReturnValueOnce({
      code: 0,
      signal: null,
      stdout: '',
      stdoutBytes: Buffer.from(
        '\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\\OpenSSH\r\n    DefaultShell    REG_SZ    C:\\Users\\测试\\pwsh.exe\r\n\r\n',
        'utf8'
      ),
      stderr: '',
      timedOut: false
    })

    expect(readOpenSshDefaultShell()).toBe('C:\\Users\\测试\\pwsh.exe')
    expect(runProcessSync).toHaveBeenCalledTimes(1)
  })

  it('retries after cooldown instead of caching mojibake when the OEMCP lookup fails', () => {
    let now = 1_000
    vi.spyOn(performance, 'now').mockImplementation(() => now)

    runProcessSync
      .mockReturnValueOnce({
        code: 0,
        signal: null,
        stdout: '',
        stdoutBytes: CP936_TEST_SHELL_BYTES,
        stderr: '',
        timedOut: false
      })
      .mockReturnValueOnce({
        code: null,
        signal: 'SIGKILL',
        stdout: '',
        stderr: '',
        timedOut: true
      })
      .mockReturnValueOnce({
        code: 0,
        signal: null,
        stdout: '',
        stdoutBytes: CP936_TEST_SHELL_BYTES,
        stderr: '',
        timedOut: false
      })
      .mockReturnValueOnce(OEMCP_936_RESULT)

    expect(readOpenSshDefaultShell()).toBe('')
    // Inside the 30s cooldown window, no retry runs.
    now += 10_000
    expect(readOpenSshDefaultShell()).toBe('')
    expect(runProcessSync).toHaveBeenCalledTimes(2)

    // After the cooldown expires, both probes run again and cache the decoded shell.
    now += 25_000
    expect(readOpenSshDefaultShell()).toBe('C:\\Users\\测试\\pwsh.exe')
    expect(readOpenSshDefaultShell()).toBe('C:\\Users\\测试\\pwsh.exe')
    expect(runProcessSync).toHaveBeenCalledTimes(4)
  })

  it('uses an available native UTF-16 registry reader before falling back to reg.exe', () => {
    expect(
      readOpenSshDefaultShell({
        readNativeDefaultShell: () => 'C:\\Users\\学习\\pwsh.exe'
      })
    ).toBe('C:\\Users\\学习\\pwsh.exe')
    expect(runProcessSync).not.toHaveBeenCalled()
  })

  it('memoizes an unset value when reg.exe exits 1 without querying OEMCP', () => {
    runProcessSync.mockReturnValueOnce({
      code: 1,
      signal: null,
      stdout: '',
      stdoutBytes: Buffer.alloc(0),
      stderr: '',
      timedOut: false
    })

    expect(readOpenSshDefaultShell()).toBe('')
    expect(readOpenSshDefaultShell()).toBe('')
    expect(runProcessSync).toHaveBeenCalledTimes(1)
  })

  it('falls back to UTF-8 and caches when OEMCP has no TextDecoder', () => {
    runProcessSync
      .mockReturnValueOnce({
        code: 0,
        signal: null,
        stdout: '',
        stdoutBytes: CP936_TEST_SHELL_BYTES,
        stderr: '',
        timedOut: false
      })
      .mockReturnValueOnce({
        code: 0,
        signal: null,
        stdout:
          '\r\nHKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Control\\Nls\\CodePage\r\n    OEMCP    REG_SZ    437\r\n\r\n',
        stderr: '',
        timedOut: false
      })

    expect(readOpenSshDefaultShell()).toBe('C:\\Users\\\uFFFD\uFFFD\uFFFD\uFFFD\\pwsh.exe')
    expect(readOpenSshDefaultShell()).toBe('C:\\Users\\\uFFFD\uFFFD\uFFFD\uFFFD\\pwsh.exe')
    expect(runProcessSync).toHaveBeenCalledTimes(2)
  })
})
