import { describe, expect, it } from 'vitest'
import { getGitCloneFailureMessage } from './git-clone-failure-message'

describe('getGitCloneFailureMessage', () => {
  it('removes SGR sequences that use colon subparameters', () => {
    const stderr = 'fatal: \u001b[38:2::255:85:85mRepository not found\u001b[0m\n'
    expect(getGitCloneFailureMessage(stderr)).toBe('fatal: Repository not found')
  })

  it('redacts credentials split by escape sequences', () => {
    const stderr =
      'fa\u001b[4:3mtal: unable to access https:\u001b[4:3m//alice:secret@example.com/repo.git\n'
    const message = getGitCloneFailureMessage(stderr)
    expect(message).not.toContain('secret')
    expect(message).not.toContain('\u001b')
    expect(message.startsWith('fatal: unable to access https://')).toBe(true)
  })

  it('removes OSC 8 hyperlinks', () => {
    const stderr =
      'fatal: \u001b]8;;https://example.com/repo\u001b\\repository\u001b]8;;\u001b\\ not found\n'
    expect(getGitCloneFailureMessage(stderr)).toBe('fatal: repository not found')
  })
})
