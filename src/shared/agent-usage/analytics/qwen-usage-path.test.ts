import { describe, expect, it } from 'vitest'
import { join } from 'node:path'
import {
  resolveQwenHomeDir,
  resolveQwenRuntimeBaseDir,
  resolveQwenScanRoots,
  resolveQwenTokenUsageDir
} from './qwen-usage-path'

describe('resolveQwenHomeDir', () => {
  it('honors an absolute or tilde QWEN_HOME and ignores a relative override', () => {
    const home = process.platform === 'win32' ? 'C:\\Users\\me' : '/Users/me'
    const absolute = process.platform === 'win32' ? 'D:\\qwen-home' : '/opt/qwen'

    expect(resolveQwenHomeDir({ QWEN_HOME: absolute }, home)).toBe(absolute)
    expect(resolveQwenHomeDir({ QWEN_HOME: '~/tools/qwen' }, home)).toBe(
      join(home, 'tools', 'qwen')
    )
    expect(resolveQwenHomeDir({ QWEN_HOME: 'relative/qwen' }, home)).toBe(join(home, '.qwen'))
    expect(resolveQwenHomeDir({}, home)).toBe(join(home, '.qwen'))
    expect(resolveQwenTokenUsageDir({ QWEN_HOME: absolute }, home)).toBe(join(absolute, 'usage'))
  })

  it('prefers QWEN_RUNTIME_DIR for token paths and merges managed account roots', () => {
    const home = process.platform === 'win32' ? 'C:\\Users\\me' : '/Users/me'
    const runtime = process.platform === 'win32' ? 'E:\\qwen-runtime' : '/var/qwen-runtime'
    const managed = join(home, 'orca-qwen-account')

    expect(resolveQwenRuntimeBaseDir({ QWEN_RUNTIME_DIR: runtime }, home)).toBe(runtime)
    expect(resolveQwenTokenUsageDir({ QWEN_RUNTIME_DIR: runtime }, home)).toBe(
      join(runtime, 'usage')
    )
    expect(resolveQwenScanRoots({ QWEN_RUNTIME_DIR: runtime }, home, [managed])).toEqual(
      [join(home, '.qwen'), managed, runtime].sort()
    )
  })

  it('collapses a trailing-slash QWEN_RUNTIME_DIR that matches QWEN_HOME', () => {
    // Skip Windows: drive-letter roots and separators differ from this POSIX alias case.
    if (process.platform === 'win32') {
      return
    }
    const home = '/Users/me'
    const qwenHome = join(home, '.qwen')
    expect(
      resolveQwenScanRoots({ QWEN_HOME: qwenHome, QWEN_RUNTIME_DIR: `${qwenHome}/` }, home)
    ).toEqual([qwenHome])
  })

  it('preserves a literal trailing backslash in POSIX QWEN_HOME directory names', () => {
    if (process.platform === 'win32') {
      return
    }
    const home = '/Users/me'
    const weird = '/tmp/qwen-home\\'
    expect(resolveQwenHomeDir({ QWEN_HOME: weird }, home)).toBe(weird)
    expect(resolveQwenScanRoots({ QWEN_HOME: weird }, home)).toContain(weird)
  })
})
