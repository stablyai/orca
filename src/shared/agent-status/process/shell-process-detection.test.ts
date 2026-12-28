import { describe, expect, it } from 'vitest'
import { isPowerShellProcess, isShellProcess, titleShowsNoAgent } from './shell-process-detection'

describe('shell-process-detection', () => {
  it('does not treat empty, whitespace, quote-only, or extension-only inputs as shells', () => {
    expect(isShellProcess('')).toBe(false)
    expect(isShellProcess('   ')).toBe(false)
    expect(isShellProcess('""')).toBe(false)
    expect(isShellProcess('.exe')).toBe(false)

    expect(isShellProcess('bash')).toBe(true)
    expect(isShellProcess('/bin/zsh')).toBe(true)
    expect(isShellProcess('C:\\Program Files\\Git\\bin\\bash.exe')).toBe(true)
    expect(isPowerShellProcess('pwsh.exe')).toBe(true)
  })

  it('does not treat trailing-slash directory paths or titles as bare shells', () => {
    expect(isShellProcess('/Users/alice/projects/orca/')).toBe(false)
    expect(isShellProcess('C:\\Users\\alice\\projects\\orca\\')).toBe(false)
    expect(titleShowsNoAgent('~/projects/orca/')).toBe(false)
    expect(titleShowsNoAgent('/Users/alice/projects/orca/')).toBe(false)

    expect(titleShowsNoAgent('zsh')).toBe(true)
    expect(titleShowsNoAgent('')).toBe(false)
  })
})
