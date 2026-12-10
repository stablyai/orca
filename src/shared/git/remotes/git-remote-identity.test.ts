import { describe, expect, it } from 'vitest'
import {
  deriveGitRemoteIdentity,
  deriveOriginStandInRemoteName,
  normalizeGitRemoteUrl
} from './git-remote-identity'

describe('normalizeGitRemoteUrl', () => {
  it('rejects file:// URLs that carry a hostname', () => {
    expect(normalizeGitRemoteUrl('file://fileserver/share/repo.git')).toBeNull()
  })

  it('rejects local paths with a colon after a path separator', () => {
    expect(normalizeGitRemoteUrl('/tmp/work:1/repo.git')).toBeNull()
  })
})

describe('deriveGitRemoteIdentity and deriveOriginStandInRemoteName', () => {
  it('skips local file:// and colon-path origin remotes in favor of a network remote', () => {
    const stdout = [
      'origin\tfile://fileserver/share/repo.git (fetch)',
      'backup\t/tmp/work:1/repo.git (fetch)',
      'github\tgit@github.com:stablyai/orca.git (fetch)'
    ].join('\n')

    expect(deriveGitRemoteIdentity(stdout)).toEqual({
      canonicalKey: 'github.com/stablyai/orca',
      remoteName: 'github',
      remoteUrl: 'git@github.com:stablyai/orca.git'
    })
    expect(deriveOriginStandInRemoteName(stdout)).toBe('github')
  })
})
