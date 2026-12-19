import { describe, expect, it } from 'vitest'
import { classifyPluginGitAccessFailure, pluginGitTransport } from './plugin-git-access-failure'

describe('pluginGitTransport', () => {
  it.each([
    { url: 'https://github.com/org/repo.git', expected: 'https' },
    { url: 'HTTPS://github.com/org/repo.git', expected: 'https' },
    { url: 'Https://gitlab.com/org/repo.git', expected: 'https' },
    { url: '  HTTPS://github.com/org/repo.git', expected: 'https' },
    { url: 'ssh://git@github.com/org/repo.git', expected: 'ssh' },
    { url: 'git@github.com:org/repo.git', expected: 'ssh' }
  ])('classifies $url as $expected', ({ url, expected }) => {
    expect(pluginGitTransport(url)).toBe(expected)
  })
})

describe('classifyPluginGitAccessFailure', () => {
  it('gives HTTPS credential guidance for uppercase HTTPS:// URLs', () => {
    const failure = classifyPluginGitAccessFailure({
      error: "fatal: could not read Username for 'https://github.com': terminal prompts disabled",
      url: 'HTTPS://github.com/org/repo.git',
      executionHost: 'this computer'
    })

    expect(failure?.transport).toBe('https')
    expect(failure?.nextSteps[0]).toContain('gh auth login')
  })
})
