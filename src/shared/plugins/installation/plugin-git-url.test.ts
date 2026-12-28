import { describe, expect, it } from 'vitest'
import {
  isOfficialMarketplaceGitSource,
  isOfficialOrganizationGitSource,
  isSameGitRepository,
  parseGitRepositoryIdentity
} from '../catalog/plugin-marketplace'
import { parsePluginInstallLink } from '../catalog/plugin-install-link'
import { parsePluginGitInstallInput } from './plugin-git-install-input'
import { isSafePluginGitUrl, parsePluginGitUrl } from './plugin-git-url'

describe('plugin-git-url parser differential defense', () => {
  it.each([
    [
      'https backslash authority spoof',
      'https://github.com\\@evil.test/../stablyai/orca-plugins.git'
    ],
    [
      'https backslash port spoof',
      'https://github.com:443\\@evil.test/../stablyai/orca-plugins.git'
    ],
    ['https missing double slash', 'https:/github.com/stablyai/orca-plugins.git'],
    ['https single colon scp-like', 'https:github.com/stablyai/orca-plugins.git'],
    ['https triple slash', 'https:///github.com/stablyai/orca-plugins.git'],
    ['https userinfo', 'https://user@github.com/stablyai/orca-plugins.git'],
    ['https empty userinfo', 'https://@github.com/stablyai/orca-plugins.git'],
    ['https percent-encoded host', 'https://github%2ecom/stablyai/orca-plugins.git'],
    ['https query string', 'https://github.com/stablyai/orca-plugins.git?x=1'],
    ['https fragment', 'https://github.com/stablyai/orca-plugins.git#main'],
    ['ssh encoded slash traversal', 'ssh://git@github.com/stablyai/x%2F..%2F..%2Fevil/repo.git'],
    [
      'ssh encoded backslash traversal',
      'ssh://git@github.com/stablyai/x%5C..%5C..%5Cevil/repo.git'
    ],
    ['ssh encoded dot segment', 'ssh://git@github.com/stablyai/%2e%2e/evil/repo.git'],
    ['ssh literal dot segment', 'ssh://git@github.com/stablyai/../evil/repo.git'],
    ['ssh authority %2f hijack', 'ssh://git@evil.test%2f@github.com/stablyai/orca-plugins.git'],
    [
      'ssh authority %3a port hijack',
      'ssh://git@evil.test%3a2222%2f@github.com/stablyai/orca-plugins.git'
    ],
    ['ssh authority bracket hijack', 'ssh://git@[evil.test]@github.com/stablyai/orca-plugins.git'],
    ['ssh authority %5b hijack', 'ssh://git@%5bevil.test%5d@github.com/stablyai/orca-plugins.git'],
    ['ssh query traversal', 'ssh://git@github.com/stablyai/orca-plugins?/../../evil/repo.git'],
    ['ssh hash traversal', 'ssh://git@github.com/stablyai/orca-plugins#/../../evil/repo.git'],
    ['ssh encoded option user', 'ssh://%2doProxyCommand=id@github.com/stablyai/orca-plugins.git'],
    ['ssh encoded option host', 'ssh://git@%2dgithub.com/stablyai/orca-plugins.git'],
    ['scp bracketed user hijack', '[evil.test]x@github.com:stablyai/orca-plugins.git'],
    ['scp dot traversal', 'git@github.com:stablyai/../evil/repo.git'],
    ['scp encoded slash', 'git@github.com:stablyai/x%2F..%2Fevil/repo.git'],
    ['control character', 'https://github.com/stablyai/orca-plugins.git\n']
  ])('rejects %s', (_label, url) => {
    expect(parsePluginGitUrl(url)).toBeNull()
    expect(isSafePluginGitUrl(url)).toBe(false)
    expect(parseGitRepositoryIdentity(url)).toBeNull()
    expect(isOfficialOrganizationGitSource(url)).toBe(false)
    expect(isOfficialMarketplaceGitSource(url)).toBe(false)
    expect(isSameGitRepository(url, 'https://github.com/stablyai/orca-plugins.git')).toBe(false)
    expect(isSameGitRepository(url, url)).toBe(false)
  })

  it('rejects official status for non-canonical ports, non-git ssh users, and extra path segments', () => {
    for (const url of [
      'https://github.com:8443/stablyai/orca-plugins.git',
      'ssh://other@github.com/stablyai/orca-plugins.git',
      'https://github.com/stablyai/extra/orca-plugins.git',
      'ssh://git@github.com//stablyai/orca-plugins.git'
    ]) {
      expect(isSafePluginGitUrl(url)).toBe(true)
      expect(isOfficialMarketplaceGitSource(url)).toBe(false)
      expect(isOfficialOrganizationGitSource(url)).toBe(false)
    }
    expect(isOfficialMarketplaceGitSource('https://github.com/stablyai/orca-plugins.git')).toBe(
      true
    )
    expect(isOfficialMarketplaceGitSource('git@github.com:stablyai/orca-plugins.git')).toBe(true)
    expect(isOfficialMarketplaceGitSource('ssh://git@github.com/stablyai/orca-plugins.git')).toBe(
      true
    )
    expect(
      isOfficialMarketplaceGitSource('ssh://git@github.com:22/stablyai/orca-plugins.git')
    ).toBe(true)
  })

  it.each([
    'https://github.com/stablyai/orca-plugins.git',
    'https://dev.azure.com/org/My%20Project/_git/My%20Repo',
    'https://git_internal.corp:8443/team/plugin.git',
    'https://[::1]:8443/team/plugin.git',
    'ssh://user%40corp.com@git_internal.corp:2222/team/my%20plugin.git',
    'ssh://git@CorpGit/team/my plugin.git',
    'ssh://git@[::1]:2222/team/plugin.git',
    'git@git_internal.corp:team/plugin.git',
    'git@[::1]:team/plugin.git',
    'alice@host:/team/demo.git'
  ])('accepts honest plugin Git URL %s', (url) => {
    const parsed = parsePluginGitUrl(url)
    expect(parsed).not.toBeNull()
    expect(parsed?.gitUrl).toBe(url)
  })

  it('rejects spoofed backslash catalog links and install inputs', () => {
    const spoof = 'https://github.com\\@evil.test/../stablyai/orca-plugins.git'
    expect(
      parsePluginInstallLink(`orca://plugins/stablyai.demo?catalog=${encodeURIComponent(spoof)}`)
    ).toBeNull()
    expect(parsePluginGitInstallInput(spoof)).toEqual({ ok: false, reason: 'invalid-git-url' })
    expect(parsePluginGitInstallInput('https://token@github.com/acme/demo')).toEqual({
      ok: false,
      reason: 'git-url-credentials'
    })
  })
})
