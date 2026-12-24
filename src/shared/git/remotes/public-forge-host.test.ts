import { describe, expect, it } from 'vitest'
import { getPublicForgeProviderForHost } from './public-forge-host'
import { parseWorkspaceReferenceUrl } from '../../workspace-attachments/workspace-reference-identity'

describe('getPublicForgeProviderForHost', () => {
  it('recognizes atomgit.com', () => {
    expect(getPublicForgeProviderForHost('atomgit.com')).toBe('atomgit')
    expect(getPublicForgeProviderForHost('www.atomgit.com')).toBe('atomgit')
  })

  it('keeps existing hosts stable', () => {
    expect(getPublicForgeProviderForHost('github.com')).toBe('github')
    expect(getPublicForgeProviderForHost('gitlab.com')).toBe('gitlab')
    expect(getPublicForgeProviderForHost('codeberg.org')).toBe('gitea')
    expect(getPublicForgeProviderForHost('example.com')).toBeNull()
  })
})

describe('parseWorkspaceReferenceUrl for AtomGit', () => {
  it('accepts an AtomGit PR URL', () => {
    const item = parseWorkspaceReferenceUrl('https://atomgit.com/JaneConan/demo/pulls/12')
    expect(item.provider).toBe('atomgit')
    expect(item.type).toBe('pr')
    expect(item.number).toBe(12)
  })

  it('accepts an AtomGit issue URL', () => {
    const item = parseWorkspaceReferenceUrl('https://atomgit.com/JaneConan/demo/issues/7')
    expect(item.provider).toBe('atomgit')
    expect(item.type).toBe('issue')
    expect(item.number).toBe(7)
  })

  it('rejects mismatched provider routes', () => {
    expect(() => parseWorkspaceReferenceUrl('https://atomgit.com/JaneConan/demo/pull/12')).toThrow()
  })
})
