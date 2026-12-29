import { describe, expect, it } from 'vitest'
import { parsePluginGitInstallInput } from './plugin-git-install-input'

describe('parsePluginGitInstallInput', () => {
  it('reads Codeberg tag and commit pages as a repository and ref', () => {
    expect(parsePluginGitInstallInput('https://codeberg.org/o/r/src/tag/v1.2.0')).toEqual({
      ok: true,
      url: 'https://codeberg.org/o/r',
      ref: 'v1.2.0'
    })
    const sha = '0123456789abcdef0123456789abcdef01234567'
    expect(
      parsePluginGitInstallInput(`https://codeberg.org/o/r/src/commit/${sha}/README.md`)
    ).toEqual({
      ok: true,
      url: 'https://codeberg.org/o/r',
      ref: sha
    })
  })

  it('keeps a `-` segment inside a GitHub ref', () => {
    expect(parsePluginGitInstallInput('https://github.com/o/r/tree/feature/-/example')).toEqual({
      ok: true,
      url: 'https://github.com/o/r',
      ref: 'feature/-/example'
    })
    expect(parsePluginGitInstallInput('https://github.com/o/r/tree/-/foo')).toEqual({
      ok: false,
      reason: 'invalid-git-ref'
    })
  })

  it('reads a GitLab subgroup project named like a page kind', () => {
    expect(parsePluginGitInstallInput('https://gitlab.com/g/sub/releases/-/tree/main')).toEqual({
      ok: true,
      url: 'https://gitlab.com/g/sub/releases',
      ref: 'main'
    })
    expect(
      parsePluginGitInstallInput('https://gitlab.com/g/sub/tree/-/blob/main/README.md')
    ).toEqual({
      ok: true,
      url: 'https://gitlab.com/g/sub/tree',
      ref: ''
    })
    expect(
      parsePluginGitInstallInput('https://gitlab.example.com/g/sub/tree/p/-/blob/main/README.md')
    ).toEqual({ ok: true, url: 'https://gitlab.example.com/g/sub/tree/p', ref: '' })
    expect(parsePluginGitInstallInput('https://gitlab.example.com/g/sub/blob/p')).toEqual({
      ok: true,
      url: 'https://gitlab.example.com/g/sub/blob/p',
      ref: ''
    })
    expect(
      parsePluginGitInstallInput('https://gitlab.com/g/sub/src/branch/p/-/graphs/main')
    ).toEqual({ ok: true, url: 'https://gitlab.com/g/sub/src/branch/p', ref: '' })
    expect(parsePluginGitInstallInput('https://gitlab.com/g/sub/releases')).toEqual({
      ok: true,
      url: 'https://gitlab.com/g/sub/releases',
      ref: ''
    })
    expect(parsePluginGitInstallInput('https://gitlab.com/g/sub/releases/tools.git')).toEqual({
      ok: true,
      url: 'https://gitlab.com/g/sub/releases/tools.git',
      ref: ''
    })
    expect(parsePluginGitInstallInput('https://gitlab.com/o/r/tree/main')).toEqual({
      ok: true,
      url: 'https://gitlab.com/o/r',
      ref: 'main'
    })
  })

  it('reads encoded slashes in a page ref but not in the repository path', () => {
    for (const page of [
      'https://github.com/o/r/tree/feature%2Fdemo',
      'https://gitlab.com/o/r/-/tree/feature%2fdemo'
    ]) {
      expect(parsePluginGitInstallInput(page)).toEqual({
        ok: true,
        url: page.startsWith('https://github')
          ? 'https://github.com/o/r'
          : 'https://gitlab.com/o/r',
        ref: 'feature/demo'
      })
    }
    for (const spoof of [
      'https://github.com/o%2Fr',
      'https://github.com/o/r%2Ftree/main',
      'https://github.com/o/r/tree/x%2F..%2Fy',
      'https://github.com/o/r/tree/x%5Cy'
    ]) {
      expect(parsePluginGitInstallInput(spoof)).toEqual({ ok: false, reason: 'invalid-git-url' })
    }
  })

  it('reads the anchor of a GitHub file tab as no version', () => {
    const refOf = (suffix: string) => {
      const parsed = parsePluginGitInstallInput(`https://github.com/o/r${suffix}`)
      return parsed.ok ? parsed.ref : parsed.reason
    }
    expect(refOf('?tab=readme-ov-file#readme')).toBe('')
    expect(refOf('?tab=MIT-1-ov-file#MIT-1-ov-file')).toBe('')
    expect(refOf('?tab=readme-ov-file#v1.2.0')).toBe('v1.2.0')
    // What the CLI passes for `--ref`, which must never be dropped.
    expect(refOf('#release-ov-file')).toBe('release-ov-file')
  })

  it('refuses SCP sources the lockfile cannot record', () => {
    for (const source of ['git@my_host:o/r', 'git@host:my repo', 'git@[::1]:o/r']) {
      expect(parsePluginGitInstallInput(source)).toEqual({ ok: false, reason: 'invalid-git-url' })
    }
    for (const url of ['git@my-host:o/r', 'ssh://git@my_host/o/r', 'ssh://git@[::1]/o/r']) {
      expect(parsePluginGitInstallInput(url)).toEqual({ ok: true, url, ref: '' })
    }
  })
})
