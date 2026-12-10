import { describe, expect, it } from 'vitest'
import { normalizeGitRemoteUrl } from './git-remote-identity'

describe('normalizeGitRemoteUrl', () => {
  it('treats a file:// URL as a local remote, never a network host', () => {
    expect(normalizeGitRemoteUrl('file:///Users/alice/repo.git')).toBeNull()
    // A file URL with a host is still the local file transport (e.g. an SMB share), not a forge.
    expect(normalizeGitRemoteUrl('file://server/share/repo.git')).toBeNull()
  })

  it('does not read a colon inside a local path as scp-like host:path', () => {
    expect(normalizeGitRemoteUrl('/tmp/work:1/repo.git')).toBeNull()
    expect(normalizeGitRemoteUrl('./dir:2/repo')).toBeNull()
  })

  it('strips an upper-case .GIT suffix like .git', () => {
    expect(normalizeGitRemoteUrl('https://github.com/stablyai/orca.GIT')).toBe(
      'github.com/stablyai/orca'
    )
  })

  it('still normalizes scp-like and URL network remotes', () => {
    expect(normalizeGitRemoteUrl('git@github.com:stablyai/orca.git')).toBe(
      'github.com/stablyai/orca'
    )
    expect(normalizeGitRemoteUrl('https://github.com/stablyai/orca.git')).toBe(
      'github.com/stablyai/orca'
    )
  })

  it('still treats a Windows drive path as local', () => {
    expect(normalizeGitRemoteUrl('C:/Users/alice/repo')).toBeNull()
  })
})
